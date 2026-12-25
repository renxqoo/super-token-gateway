import type { AuthSchemeConfig } from "@gateway/ai/values";
import { signUpstreamRequest, type VertexTokens } from "@gateway/runtime";

const textEncoder = new TextEncoder();

const SECRET_QUERY_PARAM_NAMES = new Set([
  "key",
  "api_key",
  "apikey",
  "access_token",
  "token",
  "secret",
  "sig",
  "signature",
  "x-amz-signature",
  "x-amz-security-token",
]);

export type ConsoleUpstreamAuthInput = {
  readonly url: URL;
  readonly headers: Headers;
  readonly method?: string | undefined;
  readonly body?: string | Uint8Array | undefined;
  readonly auth: AuthSchemeConfig;
  readonly secret: string;
  readonly vertexTokens: VertexTokens;
  readonly signal?: AbortSignal | undefined;
};

export async function applyConsoleUpstreamAuth(input: ConsoleUpstreamAuthInput): Promise<void> {
  const bodyBytes =
    input.body === undefined
      ? new Uint8Array(0)
      : typeof input.body === "string"
        ? textEncoder.encode(input.body)
        : input.body;
  const signal = input.signal ?? AbortSignal.timeout(10_000);
  await signUpstreamRequest({
    auth: input.auth,
    secret: input.secret,
    ...(input.method !== undefined ? { method: input.method } : {}),
    url: input.url,
    headers: input.headers,
    body: bodyBytes,
    vertexTokens: input.vertexTokens,
    signal,
  });
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function parseUrlSafe(input: URL | string): URL | null {
  if (input instanceof URL) return input;
  try {
    return new URL(input);
  } catch {
    return null;
  }
}

export function redactUrlSecrets(
  message: string,
  url: URL | string,
  auth?: AuthSchemeConfig | undefined,
): string {
  const parsed = parseUrlSafe(url);
  const paramNames = new Set<string>();
  const secretValues = new Set<string>();

  if (auth?.scheme === "query" && auth.param_name.length > 0) {
    paramNames.add(auth.param_name);
  }
  if (parsed) {
    for (const [key, value] of parsed.searchParams.entries()) {
      const lower = key.toLowerCase();
      if (
        SECRET_QUERY_PARAM_NAMES.has(lower) ||
        (auth?.scheme === "query" && key === auth.param_name)
      ) {
        paramNames.add(key);
        if (value.length > 0) {
          secretValues.add(value);
          secretValues.add(encodeURIComponent(value));
          secretValues.add(new URLSearchParams([["k", value]]).toString().slice(2));
        }
      }
    }
    if (parsed.password.length > 0) {
      secretValues.add(parsed.password);
      try {
        secretValues.add(decodeURIComponent(parsed.password));
      } catch {
        void 0;
      }
    }
  }

  let redacted = message;
  for (const param of paramNames) {
    const rawParam = escapeRegExp(param);
    const encodedParam = escapeRegExp(encodeURIComponent(param));
    const paramPattern = rawParam === encodedParam ? rawParam : `(?:${rawParam}|${encodedParam})`;
    const queryParamRe = new RegExp(`([?&])(${paramPattern})=[^&\\s"'<>#]*`, "g");
    redacted = redacted.replace(queryParamRe, "$1$2=[REDACTED]");
  }

  const orderedSecrets = [...secretValues]
    .filter((value) => value.length >= 4)
    .sort((a, b) => b.length - a.length);
  for (const candidate of orderedSecrets) {
    redacted = redacted.replaceAll(candidate, "[REDACTED]");
  }
  return redacted;
}
