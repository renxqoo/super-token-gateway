import { GatewayError } from "@gateway/contracts";

export type CursorPageResult<TItem, TCursor> = {
  readonly items: TItem[];
  readonly hasMore: boolean;
  readonly nextCursor: TCursor | null;
};

export function sliceCursorPage<TRow, TCursor>(
  rows: readonly TRow[],
  limit: number,
  buildCursor: (last: TRow) => TCursor,
): CursorPageResult<TRow, TCursor>;
export function sliceCursorPage<TRow, TCursor, TItem>(
  rows: readonly TRow[],
  limit: number,
  buildCursor: (last: TRow) => TCursor,
  mapItem: (row: TRow) => TItem,
): CursorPageResult<TItem, TCursor>;
export function sliceCursorPage<TRow, TCursor, TItem = TRow>(
  rows: readonly TRow[],
  limit: number,
  buildCursor: (last: TRow) => TCursor,
  mapItem?: (row: TRow) => TItem,
): CursorPageResult<TItem, TCursor> {
  const safeLimit = Math.max(0, Math.trunc(limit));
  const hasMore = rows.length > safeLimit;
  const sliced = hasMore ? rows.slice(0, safeLimit) : [...rows];
  const last = sliced.at(-1);
  const nextCursor = hasMore && last !== undefined ? buildCursor(last) : null;
  const items = mapItem ? sliced.map(mapItem) : (sliced as unknown as TItem[]);
  return { items, hasMore, nextCursor };
}

export function assertDateBounds(
  fromIso: string,
  toIso: string,
  maxDays?: number,
): { readonly fromMs: number; readonly toMs: number } {
  const fromMs = Date.parse(fromIso);
  const toMs = Date.parse(toIso);
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) {
    throw new GatewayError(400, "invalid_date_range", "Invalid date range");
  }
  if (fromMs > toMs) {
    throw new GatewayError(400, "invalid_date_range", "from must not exceed to");
  }
  if (maxDays !== undefined && toMs - fromMs > maxDays * 86_400_000) {
    throw new GatewayError(400, "invalid_date_range", `Date range cannot exceed ${maxDays} days`);
  }
  return { fromMs, toMs };
}

export function parsePositiveBigInt(raw: unknown, fallback: bigint): bigint {
  if (typeof raw === "bigint") return raw > 0n ? raw : fallback;
  if (typeof raw === "number" && Number.isSafeInteger(raw) && raw > 0) return BigInt(raw);
  if (typeof raw === "string" && /^[1-9][0-9]*$/.test(raw.trim())) return BigInt(raw.trim());
  return fallback;
}

export function defaultUtcDateRange(
  days = 30,
  now = new Date(),
): { readonly from: string; readonly to: string } {
  return {
    from: new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10),
    to: now.toISOString().slice(0, 10),
  };
}

export function roundNullable(
  raw: string | number | null | undefined,
  decimals = 2,
): number | null {
  if (raw === null || raw === undefined) return null;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return null;
  const factor = 10 ** decimals;
  return Math.round(parsed * factor) / factor;
}
