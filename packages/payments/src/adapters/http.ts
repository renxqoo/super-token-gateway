import { timingSafeEqual } from "node:crypto";
import {
  GatewayError,
  UpstreamPreDispatchError,
  hasControlChar,
  readBounded,
} from "@gateway/contracts";
import type { FiatCurrency } from "@gateway/db";
import { isCurrencyCode } from "@gateway/kernel";
import { safeFetch } from "@gateway/runtime";
import { type HttpClientOptions, failPayment } from "../types.ts";

const DECIMAL_RE = /^(0|[1-9][0-9]{0,9})(?:\.([0-9]{1,2}))?$/;
const HEX_RE = /^[0-9a-f]+$/i;

export const cmpAscii = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function isAllowedUrl(raw: string, allowWeixin: boolean): boolean {
  if (hasControlChar(raw)) return false;
  try {
    const p = new URL(raw).protocol.toLowerCase();
    return p === "http:" || p === "https:" || (allowWeixin && p === "weixin:");
  } catch {
    return false;
  }
}

export const assertSafeUrl = (raw: string, allowWeixin = false): string =>
  isAllowedUrl(raw, allowWeixin) ? raw : failPayment("INVALID_URL", "Disallowed or malformed URL");
export const sanitizeHttpUrl = (raw: string | undefined): string | undefined =>
  raw && isAllowedUrl(raw, false) ? raw : undefined;

export const canonicalSignString = (p: Readonly<Record<string, string>>, keepType = false) =>
  Object.keys(p)
    .filter((k) => k !== "sign" && (keepType || k !== "sign_type") && (p[k] ?? "") !== "")
    .sort(cmpAscii)
    .map((k) => `${k}=${p[k]!}`)
    .join("&");

export function buildSignedUrl(base: string, params: Readonly<Record<string, string>>): string {
  const url = new URL(base);
  for (const k of Object.keys(params).sort(cmpAscii)) url.searchParams.set(k, params[k]!);
  return url.toString();
}

export function parseNonNegativeFiatDecimalToCents(raw: string): number {
  const m = DECIMAL_RE.exec(raw);
  if (!m) failPayment("INVALID_AMOUNT", `Invalid fiat decimal: ${raw}`);
  const cents = Number(m[1]!) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
  if (!Number.isSafeInteger(cents) || cents < 0)
    failPayment("INVALID_AMOUNT", `Invalid fiat decimal: ${raw}`);
  return cents;
}

export function parseFiatDecimalToCents(raw: string): number {
  const cents = parseNonNegativeFiatDecimalToCents(raw);
  if (cents <= 0) failPayment("INVALID_AMOUNT", `Fiat amount must be positive: ${raw}`);
  return cents;
}

export function formatMinorUnitsToDecimal(minorUnits: number, minorDigits = 2): string {
  if (!Number.isSafeInteger(minorUnits) || minorUnits < 0)
    failPayment("INVALID_AMOUNT", "minorUnits must be a non-negative safe integer");
  if (!Number.isInteger(minorDigits) || minorDigits < 0 || minorDigits > 9)
    failPayment("INVALID_AMOUNT", "minorDigits must be an integer between 0 and 9");
  if (minorDigits === 0) return String(minorUnits);
  const n = BigInt(minorUnits);
  const scale = 10n ** BigInt(minorDigits);
  return `${n / scale}.${(n % scale).toString().padStart(minorDigits, "0")}`;
}

export function formatCentsToDecimal(cents: number): string {
  if (!Number.isSafeInteger(cents) || cents <= 0)
    failPayment("INVALID_AMOUNT", "fiatAmountCents must be positive integer");
  return formatMinorUnitsToDecimal(cents, 2);
}

export function timingSafeHexEqual(a: string, b: string): boolean {
  if (
    !a.length ||
    a.length !== b.length ||
    a.length % 2 !== 0 ||
    !HEX_RE.test(a) ||
    !HEX_RE.test(b)
  )
    return false;
  const [bufA, bufB] = [Buffer.from(a, "hex"), Buffer.from(b, "hex")];
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

export function normalizeFiatCurrency(raw: unknown): FiatCurrency {
  const u = typeof raw === "string" ? raw.trim().toUpperCase() : "";
  if (isCurrencyCode(u)) return u;
  failPayment("UNSUPPORTED_FIAT_CURRENCY", `Unsupported fiat: ${String(raw)}`);
}

export function parseJsonRecord(raw: string, label: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    failPayment("INVALID_WEBHOOK_PAYLOAD", `Malformed JSON in ${label}`, 400, e);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    failPayment("INVALID_WEBHOOK_PAYLOAD", `Expected JSON object in ${label}`);
  return parsed as Record<string, unknown>;
}

export const asRecord = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
export const nonEmptyStr = (v: unknown): string | undefined =>
  typeof v === "string" && v.trim().length > 0 ? v.trim() : undefined;
export const requireNonEmptyStr = (v: unknown, f: string): string =>
  nonEmptyStr(v) ?? failPayment("INVALID_WEBHOOK_PAYLOAD", `Missing ${f}`);
export function requirePosInt(v: unknown, f: string): number {
  if (typeof v === "number" && Number.isSafeInteger(v) && v > 0) return v;
  failPayment("INVALID_WEBHOOK_PAYLOAD", `Invalid positive integer ${f}`);
}
export const parseUrlEncodedBody = (rawBody: Uint8Array): Record<string, string> =>
  Object.fromEntries(new URLSearchParams(new TextDecoder().decode(rawBody)).entries());

export function upstreamErrorStatus(httpStatus: number): number {
  return httpStatus >= 400 && httpStatus < 500 && httpStatus !== 408 && httpStatus !== 409
    ? httpStatus
    : 502;
}

export async function readBoundedText(response: Response, maxBytes = 1024 * 1024): Promise<string> {
  try {
    const bytes = await readBounded(response.body, maxBytes);
    return new TextDecoder().decode(bytes);
  } catch (error) {
    if (error instanceof GatewayError && error.code === "body_too_large") {
      failPayment(
        "UPSTREAM_RESPONSE_TOO_LARGE",
        `Payment provider response exceeds ${maxBytes} bytes`,
        502,
        error,
      );
    }
    failPayment("UPSTREAM_REQUEST_FAILED", "Failed to read payment provider response", 502, error);
  }
}

export async function paymentFetch(url: URL, init: RequestInit, opts?: HttpClientOptions) {
  const merged = init.signal
    ? init
    : { ...init, signal: AbortSignal.timeout(opts?.timeoutMs ?? 10_000) };
  if (opts?.fetchFn) return opts.fetchFn(url, merged);
  try {
    return await safeFetch(url, merged, opts?.allowPrivate ?? false, opts?.privateCidrs ?? []);
  } catch (e) {
    if (e instanceof UpstreamPreDispatchError)
      failPayment("UNSAFE_UPSTREAM_URL", e.message, 400, e);
    failPayment("UPSTREAM_REQUEST_FAILED", "Payment provider request failed", 502, e);
  }
}
