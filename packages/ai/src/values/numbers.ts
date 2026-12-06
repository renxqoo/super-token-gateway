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
): boolean {
  if (total === undefined) return true;
  if (write5m === undefined) return write1h === undefined || BigInt(write1h) <= BigInt(total);
  if (write1h === undefined) return BigInt(write5m) <= BigInt(total);
  return BigInt(write5m) + BigInt(write1h) === BigInt(total);
}
