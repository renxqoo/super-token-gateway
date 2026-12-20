export class NumericLiteralError extends Error {
  constructor(
    readonly code: "numeric_limit" | "invalid_numeric_literal",
    message: string,
  ) {
    super(message);
    this.name = "NumericLiteralError";
  }
}

export function normalizedNumber(source: string): {
  digits: string;
  exponent: number;
  negative: boolean;
} {
  if (source.length > 200)
    throw new NumericLiteralError("numeric_limit", "Numeric literal exceeds protocol budget");
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d{1,5}))?$/.exec(source);
  if (!match)
    throw new NumericLiteralError("invalid_numeric_literal", "Invalid protocol numeric literal");
  let digits = `${match[2]}${match[3] ?? ""}`.replace(/^0+/, "");
  let exponent = Number(match[4] ?? "0") - (match[3]?.length ?? 0);
  if (!digits) return { digits: "0", exponent: 0, negative: false };
  const trimmed = digits.replace(/0+$/, "");
  exponent += digits.length - trimmed.length;
  digits = trimmed;
  return { digits, exponent, negative: match[1] === "-" };
}

function isNonNegativeIntString(value: string): boolean {
  const len = value.length;
  if (len === 0 || len > 38) return false;
  const c0 = value.charCodeAt(0);
  if (c0 === 48) return len === 1;
  if (c0 < 49 || c0 > 57) return false;
  for (let i = 1; i < len; i++) {
    const c = value.charCodeAt(i);
    if (c < 48 || c > 57) return false;
  }
  return true;
}

export function count(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return String(value);
  if (typeof value === "string" && isNonNegativeIntString(value)) return value;
  return undefined;
}

export function cacheWritePartitionMatches(
  total: string | undefined,
  write5m: string | undefined,
  write1h: string | undefined,
  write12h?: string,
): boolean {
  if (write12h !== undefined)
    return (
      total !== undefined &&
      write5m === undefined &&
      write1h === undefined &&
      BigInt(write12h) <= BigInt(total)
    );
  if (total === undefined) return true;
  if (write5m === undefined) return write1h === undefined || BigInt(write1h) <= BigInt(total);
  if (write1h === undefined) return BigInt(write5m) <= BigInt(total);
  return BigInt(write5m) + BigInt(write1h) === BigInt(total);
}

export function coerceInteger(raw: unknown, literal: string | undefined, round: boolean) {
  let negative: boolean;
  let magnitude: number;
  let fraction: string;
  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) return;
    if (literal === undefined) {
      const result = round ? Math.round(raw) : Math.trunc(raw);
      return Number.isSafeInteger(result) ? result || 0 : undefined;
    }
    const exact = normalizedNumber(literal);
    const point = exact.digits.length + exact.exponent;
    if (point < 0) return 0;
    if (point > 16) return;
    negative = exact.negative;
    magnitude = Number(exact.digits.slice(0, point).padEnd(point, "0"));
    fraction = exact.digits.slice(point);
  } else if (typeof raw === "string") {
    const match = /^([+-]?)(?:(\d+)(?:\.(\d+))?|\.(\d+))$/.exec(raw.trim());
    if (!match) return;
    negative = match[1] === "-";
    magnitude = Number(match[2] ?? "0");
    fraction = match[3] ?? match[4] ?? "";
  } else return;
  if (
    !Number.isSafeInteger(magnitude) ||
    (magnitude === Number.MAX_SAFE_INTEGER && /[1-9]/.test(fraction))
  )
    return;
  const first = fraction[0] ?? "0";
  if (round && (first > "5" || (first === "5" && (!negative || /[1-9]/.test(fraction.slice(1))))))
    magnitude++;
  return negative && magnitude !== 0 ? -magnitude : magnitude;
}
