import type { Operation } from "./values/vocabulary.ts";
import { isForbiddenPathSegment } from "./provider/guards.ts";

export type CustomMetricExtractorSpec = {
  readonly name: string;
  readonly source: "request" | "response";
  readonly path: string;
  readonly default_value?: string | undefined;
  readonly ceiling?: string | undefined;
};

export type RequestPricingMetrics = {
  readonly n: string;
  readonly width: string;
  readonly height: string;
  readonly megapixels: string;
  readonly steps: string;
  readonly documents: string;
  readonly fps: string;
  readonly seconds: string;
};

const NON_NEG_DECIMAL_RE = /^(0|[1-9][0-9]{0,20})(\.[0-9]{1,18})?$/;
const SIZE_PAIR_RE = /^([1-9][0-9]{0,5})[xX*]([1-9][0-9]{0,5})$/;
const MEGAPIXEL_FRAC_DIGITS = 12;
const MEGAPIXEL_SCALE = 10n ** BigInt(MEGAPIXEL_FRAC_DIGITS);
const MEGAPIXEL_DIVISOR = 1n << 20n;

function toNonNegDecimalString(raw: unknown): string | undefined {
  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || raw < 0) return undefined;
    if (Number.isInteger(raw)) return String(raw);
    const fixed = raw.toFixed(12).replace(/\.?0+$/, "");
    return NON_NEG_DECIMAL_RE.test(fixed) ? fixed : undefined;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (NON_NEG_DECIMAL_RE.test(trimmed)) return trimmed;
  }
  return undefined;
}

function toPosIntBigInt(raw: unknown, max: bigint): bigint | null {
  if (typeof raw === "number" && Number.isSafeInteger(raw) && raw > 0) {
    const b = BigInt(raw);
    return b <= max ? b : null;
  }
  if (typeof raw === "string" && /^[1-9][0-9]{0,9}$/.test(raw.trim())) {
    const b = BigInt(raw.trim());
    return b <= max ? b : null;
  }
  return null;
}

function computeExactMegapixels(width: bigint, height: bigint): string {
  const pixels = width * height;
  if (pixels <= 0n) return "0";
  const scaled = (pixels * MEGAPIXEL_SCALE + MEGAPIXEL_DIVISOR - 1n) >> 20n;
  const intPart = scaled / MEGAPIXEL_SCALE;
  const fracPart = (scaled % MEGAPIXEL_SCALE)
    .toString()
    .padStart(MEGAPIXEL_FRAC_DIGITS, "0")
    .replace(/0+$/, "");
  return fracPart.length > 0 ? `${intPart.toString()}.${fracPart}` : intPart.toString();
}

export function extractRequestPricingMetrics(
  operation: Operation,
  body: Record<string, unknown>,
): RequestPricingMetrics {
  const rawN = toPosIntBigInt(body.n, 1000n) ?? 1n;
  let width = toPosIntBigInt(body.width, 65_536n) ?? 0n;
  let height = toPosIntBigInt(body.height, 65_536n) ?? 0n;

  if ((width === 0n || height === 0n) && typeof body.size === "string") {
    const match = SIZE_PAIR_RE.exec(body.size.trim());
    if (match) {
      width = BigInt(match[1]!);
      height = BigInt(match[2]!);
    }
  }
  const megapixels = width > 0n && height > 0n ? computeExactMegapixels(width, height) : "0";

  const steps = toPosIntBigInt(body.steps ?? body.num_inference_steps, 10_000n)?.toString() ?? "0";
  const documents =
    operation === "rerank" && Array.isArray(body.documents) ? String(body.documents.length) : "0";
  const fps = toPosIntBigInt(body.fps, 240n)?.toString() ?? "0";
  const seconds = toNonNegDecimalString(body.seconds ?? body.duration) ?? "0";

  return {
    n: rawN.toString(),
    width: width.toString(),
    height: height.toString(),
    megapixels,
    steps,
    documents,
    fps,
    seconds,
  };
}

function readSafeDotPath(payload: unknown, path: string): unknown {
  const segments = path.split(".");
  if (segments.length === 0 || segments.length > 6) return undefined;
  let cur: unknown = payload;
  for (const seg of segments) {
    if (!seg || isForbiddenPathSegment(seg)) return undefined;
    if (cur === null || typeof cur !== "object" || Array.isArray(cur)) return undefined;
    const rec = cur as Record<string, unknown>;
    if (!Object.hasOwn(rec, seg)) return undefined;
    cur = rec[seg];
  }
  return cur;
}

export function extractCustomMetrics(
  payload: unknown,
  extractors: readonly CustomMetricExtractorSpec[] | undefined,
  source: "request" | "response",
): Record<string, string> {
  if (!extractors || extractors.length === 0) return {};
  const out: Record<string, string> = {};
  for (const ext of extractors) {
    if (ext.source !== source) continue;
    const raw = readSafeDotPath(payload, ext.path);
    const parsed = toNonNegDecimalString(raw);
    out[ext.name] = parsed ?? ext.default_value ?? "0";
  }
  return out;
}
