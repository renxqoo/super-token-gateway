import * as nodeCrypto from "node:crypto";
import type { KeyObject } from "node:crypto";
import { GatewayError, readBounded } from "@gateway/contracts";
import { providerObject, text, type AuthSchemeConfig } from "@gateway/ai/values";
import { sha256 } from "./crypto.ts";
import { isValidHttpHeaderValue, safeFetch } from "./network.ts";

interface AwsCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  sessionToken?: string;
}
const invalid = () =>
  new GatewayError(422, "invalid_cloud_credentials", "Cloud credential configuration is invalid");
function cloudCredentials(secret: string): Record<string, unknown> {
  try {
    return providerObject(JSON.parse(secret));
  } catch {
    throw invalid();
  }
}
function awsCredentials(secret: string): AwsCredentials {
  const value = cloudCredentials(secret);
  if (
    !/^[A-Za-z0-9]{1,128}$/.test(text(value.accessKeyId)) ||
    !/^[A-Za-z0-9/+=]{1,256}$/.test(text(value.secretAccessKey)) ||
    !/^[a-z]{2}(?:-[a-z]+)+-\d+$/.test(text(value.region)) ||
    (value.sessionToken !== undefined && !/^[\x21-\x7e]{1,16384}$/.test(text(value.sessionToken)))
  )
    throw invalid();
  return {
    accessKeyId: text(value.accessKeyId),
    secretAccessKey: text(value.secretAccessKey),
    region: text(value.region),
    ...(value.sessionToken ? { sessionToken: text(value.sessionToken) } : {}),
  };
}
function azureCredentials(
  secret: string,
  defaultApiVersion?: string,
): { key: string; version: string | undefined } {
  const value = secret.startsWith("{") ? cloudCredentials(secret) : { apiKey: secret };
  const key = text(value.apiKey);
  const version = typeof value.apiVersion === "string" ? value.apiVersion : defaultApiVersion;
  if (
    !/^[\x21-\x7e]{1,4096}$/.test(key) ||
    (version !== undefined && !/^\d{4}-\d{2}-\d{2}(?:-preview)?$/.test(version))
  )
    throw invalid();
  return { key, version };
}

function hmacCredentials(secret: string): { keyId?: string; secretKey: string } {
  if (secret.startsWith("{")) {
    const value = cloudCredentials(secret);
    const secretKey = text(value.secretKey);
    const keyId = value.keyId !== undefined ? text(value.keyId) : undefined;
    if (!secretKey) throw invalid();
    if (keyId !== undefined && !isValidHttpHeaderValue(keyId)) throw invalid();
    return { ...(keyId ? { keyId } : {}), secretKey };
  }
  if (!secret) throw invalid();
  return { secretKey: secret };
}

export function validateAuthCredentials(auth: AuthSchemeConfig, secret: string): void {
  switch (auth.scheme) {
    case "none":
    case "query":
      return;
    case "bearer":
    case "header":
      if (secret && !isValidHttpHeaderValue(secret)) throw invalid();
      return;
    case "azure_key":
      azureCredentials(secret, auth.default_api_version);
      return;
    case "aws_sigv4":
      awsCredentials(secret);
      return;
    case "hmac_sha256":
      hmacCredentials(secret);
      return;
    case "gcp_vertex_oauth":
      vertexCredentials(secret);
      return;
    default: {
      const unreachable: never = auth;
      return unreachable;
    }
  }
}

export async function applyAuthToRequest(options: {
  auth: AuthSchemeConfig;
  secret: string;
  method?: string;
  url: URL;
  headers: Headers;
  body: Uint8Array;
  vertexTokens: VertexTokens;
  signal: AbortSignal;
}): Promise<void> {
  const { auth, secret, url, headers, body, vertexTokens, signal } = options;
  switch (auth.scheme) {
    case "none":
      return;
    case "bearer":
      if (secret) headers.set("authorization", `Bearer ${secret}`);
      return;
    case "header":
      if (secret) headers.set(auth.header_name, `${auth.prefix ?? ""}${secret}`);
      return;
    case "query":
      if (secret) url.searchParams.set(auth.param_name, secret);
      return;
    case "azure_key": {
      const az = azureCredentials(secret, auth.default_api_version);
      if (az.version !== undefined && !url.searchParams.has("api-version")) {
        url.searchParams.set("api-version", az.version);
      }
      headers.set("api-key", az.key);
      return;
    }
    case "aws_sigv4": {
      const creds = awsCredentials(secret);
      const amzDate = awsAmzDate();
      const signingKey = awsSigningKey(
        creds.secretAccessKey,
        amzDate.slice(0, 8),
        creds.region,
        auth.service,
      );
      signAwsRequest(
        url,
        body,
        headers,
        {
          accessKeyId: creds.accessKeyId,
          sessionToken: creds.sessionToken,
          region: creds.region,
          service: auth.service,
          amzDate,
          signingKey,
        },
        options.method,
      );
      return;
    }
    case "gcp_vertex_oauth": {
      const token = await vertexTokens.get(secret, signal);
      headers.set("authorization", `Bearer ${token}`);
      return;
    }
    case "hmac_sha256": {
      const creds = hmacCredentials(secret);
      const ts = String(Math.floor(Date.now() / 1000));
      const method = (options.method ?? "POST").toUpperCase();
      const canonical = `${method}\n${url.pathname}${url.search}\n${ts}\n${sha256(body)}`;
      const digest = nodeCrypto
        .createHmac("sha256", creds.secretKey)
        .update(canonical)
        .digest(auth.encoding ?? "hex");
      headers.set(auth.timestamp_header, ts);
      headers.set(auth.signature_header, `${auth.signature_prefix ?? ""}${digest}`);
      if (auth.key_id_header && creds.keyId) {
        headers.set(auth.key_id_header, creds.keyId);
      }
      return;
    }
    default: {
      const unreachable: never = auth;
      return unreachable;
    }
  }
}

export async function signUpstreamRequest(options: {
  readonly auth: AuthSchemeConfig;
  readonly secret: string;
  readonly method?: string | undefined;
  readonly url: URL;
  readonly headers: Headers;
  readonly body: Uint8Array;
  readonly vertexTokens: VertexTokens;
  readonly signal: AbortSignal;
}): Promise<void> {
  return applyAuthToRequest({
    auth: options.auth,
    secret: options.secret,
    ...(options.method !== undefined ? { method: options.method } : {}),
    url: options.url,
    headers: options.headers,
    body: options.body,
    vertexTokens: options.vertexTokens,
    signal: options.signal,
  });
}

type ParsedVertexCredentials =
  | {
      readonly kind: "service_account";
      readonly clientEmail: string;
      readonly privateKey: KeyObject;
    }
  | {
      readonly kind: "access_token";
      readonly accessToken: string;
      readonly expiresAtMs: number;
    };

function vertexCredentials(secret: string, nowMs = Date.now()): ParsedVertexCredentials {
  const value = cloudCredentials(secret);
  if (value.type === "service_account") {
    const clientEmail = text(value.client_email);
    if (
      !/^[^\s@]+@[^\s@]+$/.test(clientEmail) ||
      (value.token_uri !== undefined && value.token_uri !== "https://oauth2.googleapis.com/token")
    )
      throw invalid();
    let privateKey: KeyObject;
    try {
      privateKey = nodeCrypto.createPrivateKey(text(value.private_key));
      if (privateKey.asymmetricKeyType !== "rsa") throw invalid();
    } catch {
      throw invalid();
    }
    return { kind: "service_account", clientEmail, privateKey };
  }
  const accessToken = text(value.access_token);
  const expiresAtMs = Date.parse(text(value.expires_at));
  if (
    !accessToken ||
    !isValidHttpHeaderValue(accessToken) ||
    !Number.isFinite(expiresAtMs) ||
    expiresAtMs <= nowMs
  )
    throw invalid();
  return { kind: "access_token", accessToken, expiresAtMs };
}
const uriEncode = (value: string) =>
  encodeURIComponent(value).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
type AwsSigningScope = {
  accessKeyId: string;
  sessionToken?: string | undefined;
  region: string;
  service: string;
  amzDate: string;
  signingKey: Uint8Array;
};
export function awsSigningKey(
  secretAccessKey: string,
  day: string,
  region: string,
  service: string,
): Buffer {
  const hmac = (key: string | Uint8Array, value: string) =>
    nodeCrypto.createHmac("sha256", key).update(value).digest();
  return hmac(hmac(hmac(hmac(`AWS4${secretAccessKey}`, day), region), service), "aws4_request");
}
export function awsAmzDate(now = new Date()): string {
  return now.toISOString().replace(/[:-]|\.\d{3}/g, "");
}
export function signAwsRequest(
  url: URL,
  body: string | Uint8Array,
  headers: Headers,
  scope: AwsSigningScope,
  method = "POST",
): void {
  const day = scope.amzDate.slice(0, 8);
  headers.set("host", url.host);
  headers.set("x-amz-date", scope.amzDate);
  headers.set("x-amz-content-sha256", sha256(body));
  if (scope.sessionToken) headers.set("x-amz-security-token", scope.sessionToken);
  const names = [...headers.keys()]
    .filter((key) => key !== "authorization" && key !== "accept")
    .sort();
  const canonicalHeaders = names
    .map((key) => `${key}:${headers.get(key)!.trim().replace(/\s+/g, " ")}\n`)
    .join("");
  const query = [...url.searchParams]
    .map(([key, value]) => [uriEncode(key), uriEncode(value)])
    .sort((a, b) =>
      a[0]! < b[0]! ? -1 : a[0]! > b[0]! ? 1 : a[1]! < b[1]! ? -1 : a[1]! > b[1]! ? 1 : 0,
    )
    .map((pair) => pair.join("="))
    .join("&");
  const path = url.pathname
    .split("/")
    .map((part) => uriEncode(part))
    .join("/");
  const canonical = [
    method.toUpperCase(),
    path,
    query,
    canonicalHeaders,
    names.join(";"),
    sha256(body),
  ].join("\n");
  const credentialScope = `${day}/${scope.region}/${scope.service}/aws4_request`;
  const toSign = `AWS4-HMAC-SHA256\n${scope.amzDate}\n${credentialScope}\n${sha256(canonical)}`;
  headers.set(
    "authorization",
    `AWS4-HMAC-SHA256 Credential=${scope.accessKeyId}/${credentialScope}, SignedHeaders=${names.join(";")}, Signature=${nodeCrypto.createHmac("sha256", scope.signingKey).update(toSign).digest("hex")}`,
  );
}
type TokenFetch = (url: URL, init: RequestInit) => Promise<Response>;
type VertexCacheEntry = {
  parsed?: ParsedVertexCredentials;
  token?: string;
  expires?: number;
  pending?: Promise<string>;
};
export class VertexTokens {
  private readonly entries = new Map<string, VertexCacheEntry>();
  constructor(
    private readonly fetchToken: TokenFetch = (url, init) => safeFetch(url, init, false),
    private readonly clock = Date.now,
  ) {}
  async get(secret: string, signal: AbortSignal): Promise<string> {
    const key = sha256(secret);
    const nowMs = this.clock();
    let entry = this.entries.get(key);
    if (entry?.parsed) {
      if (entry.parsed.kind === "access_token") {
        if (entry.parsed.expiresAtMs > nowMs + 1000) return entry.parsed.accessToken;
        this.entries.delete(key);
        throw invalid();
      }
      if (entry.token && entry.expires! > nowMs + 60000) return entry.token;
    }
    if (!entry?.parsed) {
      const parsed = vertexCredentials(secret, nowMs);
      if (parsed.kind === "access_token" && parsed.expiresAtMs <= nowMs + 1000) {
        throw invalid();
      }
      if (!entry) {
        if (this.entries.size >= 1000) {
          for (const [id, candidate] of this.entries)
            if (!candidate.pending) {
              this.entries.delete(id);
              break;
            }
          if (this.entries.size >= 1000) {
            if (parsed.kind === "access_token") return parsed.accessToken;
            throw new GatewayError(
              503,
              "cloud_auth_overloaded",
              "Cloud authentication capacity reached",
            );
          }
        }
        entry = { parsed };
        this.entries.set(key, entry);
      } else {
        entry.parsed = parsed;
      }
      if (parsed.kind === "access_token") return parsed.accessToken;
    }
    const creds = entry.parsed;
    if (!creds || creds.kind !== "service_account") throw invalid();
    if (entry.token && entry.expires! > this.clock() + 60000) return entry.token;
    signal.throwIfAborted();
    if (!entry.pending) {
      const target = entry;
      const pending = (async () => {
        const issued = Math.floor(this.clock() / 1000);
        const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString(
          "base64url",
        );
        const claims = Buffer.from(
          JSON.stringify({
            iss: creds.clientEmail,
            scope: "https://www.googleapis.com/auth/cloud-platform",
            aud: "https://oauth2.googleapis.com/token",
            iat: issued,
            exp: issued + 3600,
          }),
        ).toString("base64url");
        const input = `${header}.${claims}`;
        const assertion = `${input}.${nodeCrypto.sign("RSA-SHA256", Buffer.from(input), creds.privateKey).toString("base64url")}`;
        const timeout = AbortSignal.timeout(5000);
        const response = await this.fetchToken(new URL("https://oauth2.googleapis.com/token"), {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
            assertion,
          }),
          signal: timeout,
        });
        const bytes = await readBounded(response.body, 16384, timeout);
        if (!response.ok)
          throw new GatewayError(503, "cloud_auth_failed", "Cloud authentication failed");
        let data: Record<string, unknown>;
        try {
          data = providerObject(JSON.parse(new TextDecoder().decode(bytes)));
        } catch {
          throw new GatewayError(503, "cloud_auth_failed", "Cloud authentication failed");
        }
        const accessToken = text(data.access_token);
        const expires = Number(data.expires_in);
        if (
          !accessToken ||
          !isValidHttpHeaderValue(accessToken) ||
          data.token_type !== "Bearer" ||
          !Number.isSafeInteger(expires) ||
          expires <= 60 ||
          expires > 3600
        )
          throw invalid();
        target.token = accessToken;
        target.expires = this.clock() + expires * 1000;
        return target.token;
      })().finally(() => {
        delete target.pending;
      });
      void pending.catch(() => undefined);
      entry.pending = pending;
    }
    return new Promise<string>((resolve, reject) => {
      const abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      entry!
        .pending!.then(resolve, reject)
        .finally(() => signal.removeEventListener("abort", abort));
    });
  }
}
