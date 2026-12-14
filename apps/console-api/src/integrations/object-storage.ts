import { createHash, createHmac } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { GatewayError } from "@gateway/contracts";
import type { SystemSettingsStore } from "./settings-store.ts";

export type StoredObject = {
  bytes: Uint8Array;
  contentType: string;
};

function sanitizeKey(key: string): string {
  const cleaned = key.replace(/^\/+/, "");
  if (!cleaned || cleaned.includes("..") || cleaned.includes("\\") || /[\0\r\n]/.test(cleaned)) {
    throw new GatewayError(400, "validation_error", "Invalid storage object key");
  }
  return cleaned;
}

function sha256HexBytes(data: Uint8Array | string): string {
  return createHash("sha256").update(data).digest("hex");
}

function hmacBytes(key: Buffer | string, data: string): Buffer {
  return createHmac("sha256", key).update(data).digest();
}

function signS3Request(input: {
  method: "GET" | "PUT" | "DELETE";
  url: URL;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  payloadHash: string;
  contentType?: string;
}): Record<string, string> {
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const canonicalHeadersList: [string, string][] = [
    ["host", input.url.host],
    ["x-amz-content-sha256", input.payloadHash],
    ["x-amz-date", amzDate],
  ];
  if (input.contentType) {
    canonicalHeadersList.push(["content-type", input.contentType]);
  }
  canonicalHeadersList.sort((a, b) => a[0].localeCompare(b[0]));
  const canonicalHeaders = canonicalHeadersList.map(([k, v]) => `${k}:${v}\n`).join("");
  const signedHeaders = canonicalHeadersList.map(([k]) => k).join(";");
  const canonicalRequest = [
    input.method,
    input.url.pathname,
    "",
    canonicalHeaders,
    signedHeaders,
    input.payloadHash,
  ].join("\n");
  const credentialScope = `${dateStamp}/${input.region}/s3/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    sha256HexBytes(canonicalRequest),
  ].join("\n");
  const kDate = hmacBytes(`AWS4${input.secretAccessKey}`, dateStamp);
  const kRegion = hmacBytes(kDate, input.region);
  const kService = hmacBytes(kRegion, "s3");
  const kSigning = hmacBytes(kService, "aws4_request");
  const signature = createHmac("sha256", kSigning).update(stringToSign).digest("hex");
  return {
    "x-amz-date": amzDate,
    "x-amz-content-sha256": input.payloadHash,
    ...(input.contentType ? { "content-type": input.contentType } : {}),
    authorization: `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}

export function createObjectStorage(
  settings: SystemSettingsStore,
  fetchImpl: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> = fetch,
) {
  async function resolveConfig() {
    const setting = await settings.get("storage/object");
    return { cfg: setting.config, secrets: setting.secrets };
  }

  function localPath(localDir: string, key: string): string {
    const base = resolve(localDir);
    const full = resolve(join(base, sanitizeKey(key)));
    if (!full.startsWith(`${base}/`) && full !== base) {
      throw new GatewayError(400, "validation_error", "Invalid local storage path");
    }
    return full;
  }

  function s3Url(endpoint: string, bucket: string, key: string): URL {
    const base = endpoint.replace(/\/+$/, "");
    const encodedKey = sanitizeKey(key)
      .split("/")
      .map((part) => encodeURIComponent(part))
      .join("/");
    return new URL(`${base}/${encodeURIComponent(bucket)}/${encodedKey}`);
  }

  async function put(key: string, bytes: Uint8Array, contentType: string): Promise<void> {
    const { cfg, secrets } = await resolveConfig();
    if (cfg.driver === "s3") {
      if (!cfg.endpoint || !cfg.bucket || !secrets.access_key_id || !secrets.secret_access_key) {
        throw new GatewayError(503, "storage_unavailable", "S3 storage is not configured");
      }
      const url = s3Url(cfg.endpoint, cfg.bucket, key);
      const headers = signS3Request({
        method: "PUT",
        url,
        region: cfg.region || "auto",
        accessKeyId: secrets.access_key_id,
        secretAccessKey: secrets.secret_access_key,
        payloadHash: sha256HexBytes(bytes),
        contentType,
      });
      const res = await fetchImpl(url, {
        method: "PUT",
        headers,
        body: new Uint8Array(bytes),
        signal: AbortSignal.timeout(20_000),
      });
      await res.body?.cancel();
      if (!res.ok) {
        throw new GatewayError(502, "storage_error", `Object storage write failed (${res.status})`);
      }
      return;
    }
    const target = localPath(cfg.local_dir, key);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, bytes);
  }

  async function get(
    key: string,
    fallbackContentType = "application/octet-stream",
  ): Promise<StoredObject | null> {
    const { cfg, secrets } = await resolveConfig();
    if (cfg.driver === "s3") {
      if (!cfg.endpoint || !cfg.bucket || !secrets.access_key_id || !secrets.secret_access_key) {
        throw new GatewayError(503, "storage_unavailable", "S3 storage is not configured");
      }
      const url = s3Url(cfg.endpoint, cfg.bucket, key);
      const headers = signS3Request({
        method: "GET",
        url,
        region: cfg.region || "auto",
        accessKeyId: secrets.access_key_id,
        secretAccessKey: secrets.secret_access_key,
        payloadHash: sha256HexBytes(""),
      });
      const res = await fetchImpl(url, {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(20_000),
      });
      if (res.status === 404) {
        await res.body?.cancel();
        return null;
      }
      if (!res.ok) {
        await res.body?.cancel();
        throw new GatewayError(502, "storage_error", `Object storage read failed (${res.status})`);
      }
      const buf = new Uint8Array(await res.arrayBuffer());
      return { bytes: buf, contentType: res.headers.get("content-type") ?? fallbackContentType };
    }
    try {
      const buf = await readFile(localPath(cfg.local_dir, key));
      return { bytes: new Uint8Array(buf), contentType: fallbackContentType };
    } catch {
      return null;
    }
  }

  async function remove(key: string): Promise<void> {
    const { cfg, secrets } = await resolveConfig();
    if (cfg.driver === "s3") {
      if (!cfg.endpoint || !cfg.bucket || !secrets.access_key_id || !secrets.secret_access_key) {
        return;
      }
      const url = s3Url(cfg.endpoint, cfg.bucket, key);
      const headers = signS3Request({
        method: "DELETE",
        url,
        region: cfg.region || "auto",
        accessKeyId: secrets.access_key_id,
        secretAccessKey: secrets.secret_access_key,
        payloadHash: sha256HexBytes(""),
      });
      const res = await fetchImpl(url, {
        method: "DELETE",
        headers,
        signal: AbortSignal.timeout(10_000),
      });
      await res.body?.cancel();
      return;
    }
    await rm(localPath(cfg.local_dir, key), { force: true });
  }

  return { put, get, remove };
}

export type ObjectStorage = ReturnType<typeof createObjectStorage>;
