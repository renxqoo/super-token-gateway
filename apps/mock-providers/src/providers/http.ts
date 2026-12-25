import type { ContentfulStatusCode } from "hono/utils/http-status";

export const obj = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

export const sse = (data: unknown, event?: string): string =>
  `${event ? `event: ${event}\n` : ""}data: ${typeof data === "string" ? data : JSON.stringify(data)}\n\n`;

export function toStatus(code: number): ContentfulStatusCode {
  if (Number.isInteger(code) && code >= 200 && code <= 599) {
    return code as ContentfulStatusCode;
  }
  return 500;
}

export function extractAuthSecret(headers: Headers): string | undefined {
  const auth = headers.get("authorization");
  if (auth && auth.toLowerCase().startsWith("bearer ")) {
    const token = auth.slice(7).trim();
    if (token) return token;
  }
  for (const name of ["x-api-key", "x-goog-api-key", "api-key"]) {
    const val = headers.get(name)?.trim();
    if (val) return val;
  }
  return undefined;
}
