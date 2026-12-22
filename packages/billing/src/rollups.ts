import { NIL_UUID, type UsageRollupWatermark } from "@gateway/db";
import type { SettlementCurrency } from "@gateway/kernel";
import type { SQL } from "bun";
import * as B from "./types.ts";

type Row = B.StrRow<
  | "commit_xid_int"
  | "id"
  | "day"
  | "organization_id"
  | "api_key_id"
  | "model_id"
  | "channel_id"
  | "status"
  | "input_tokens"
  | "output_tokens"
  | "cache_read_tokens"
  | "reasoning_tokens"
  | "customer_cost_atoms"
  | "supplier_cost_usd_atoms"
  | "subsidy_atoms"
> & { customer_currency: SettlementCurrency };
const NUM_COLS = [
  "input_tokens",
  "output_tokens",
  "cache_read_tokens",
  "reasoning_tokens",
  "customer_cost_atoms",
  "supplier_cost_usd_atoms",
  "subsidy_atoms",
] as const;
type Buck = Record<"day" | "organization_id" | "api_key_id" | "model_id" | "channel_id", string> & {
  customer_currency: SettlementCurrency;
  c: bigint[];
};

function parseWm(raw: unknown): UsageRollupWatermark {
  const p = typeof raw === "string" ? (JSON.parse(raw) as unknown) : raw;
  const r =
    p && typeof p === "object" ? (p as { last_commit_xid?: unknown; last_id?: unknown }) : {};
  return {
    last_commit_xid:
      typeof r.last_commit_xid === "string" && /^\d+$/.test(r.last_commit_xid)
        ? r.last_commit_xid
        : "0",
    last_id: typeof r.last_id === "string" && r.last_id.length > 0 ? r.last_id : NIL_UUID,
  };
}

export async function refreshUsageDailyRollups(
  db: SQL,
  batchLimit = 10_000,
): Promise<B.RollupRefreshResult> {
  if (!Number.isInteger(batchLimit) || batchLimit < 1)
    throw new RangeError("batchLimit must be positive");
  return db.begin("isolation level read committed", async (tx) => {
    const [wmRow]: { value: unknown }[] =
      await tx`SELECT value FROM public.platform_settings WHERE key = 'usage_rollup_watermark' FOR UPDATE`;
    const wm = parseWm(wmRow?.value);
    const rows = await tx<Row[]>`
      SELECT public.xid8_to_int8(commit_xid)::text AS commit_xid_int, id, to_char((created_at AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD') AS day,
        organization_id, coalesce(api_key_id, ${NIL_UUID}::uuid) AS api_key_id, model_id, coalesce(channel_id, ${NIL_UUID}::uuid) AS channel_id,
        customer_currency, status, input_tokens::text, output_tokens::text, cache_read_tokens::text, reasoning_tokens::text, customer_cost_atoms::text, supplier_cost_usd_atoms::text, subsidy_atoms::text
      FROM public.usage_charges
      WHERE public.xid8_to_int8(commit_xid) < public.xid8_to_int8(pg_snapshot_xmin(pg_current_snapshot()))
        AND public.xid8_to_int8(commit_xid) >= ${wm.last_commit_xid}::bigint
        AND (public.xid8_to_int8(commit_xid), id) > (${wm.last_commit_xid}::bigint, ${wm.last_id}::uuid)
      ORDER BY public.xid8_to_int8(commit_xid) ASC, id ASC LIMIT ${batchLimit}
    `;
    if (rows.length === 0)
      return { processedRows: 0, upsertedBuckets: 0, watermark: wm, hasMore: false };
    const map = new Map<string, Buck>();
    for (const r of rows) {
      const k = `${r.day}|${r.organization_id}|${r.api_key_id}|${r.model_id}|${r.channel_id}`;
      const b = map.get(k) ?? {
        day: r.day,
        organization_id: r.organization_id,
        api_key_id: r.api_key_id,
        model_id: r.model_id,
        channel_id: r.channel_id,
        customer_currency: r.customer_currency,
        c: [0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n],
      };
      b.c[0]! += 1n;
      if (r.status === "ERROR") b.c[1]! += 1n;
      for (let i = 0; i < NUM_COLS.length; i++) b.c[i + 2]! += B.toBigInt(r[NUM_COLS[i]!], "n");
      map.set(k, b);
    }
    const keys = [...map.keys()].sort();
    const payload = keys.map((k) => {
      const { c, ...d } = map.get(k)!;
      const out: Record<string, string> = {
        ...d,
        request_count: c[0]!.toString(),
        error_count: c[1]!.toString(),
      };
      for (let i = 0; i < NUM_COLS.length; i++) out[NUM_COLS[i]!] = c[i + 2]!.toString();
      return out;
    });
    await tx`
      INSERT INTO public.usage_daily_rollups ${tx(payload)}
      ON CONFLICT (day, organization_id, api_key_id, model_id, channel_id) DO UPDATE
      SET request_count = public.usage_daily_rollups.request_count + EXCLUDED.request_count, error_count = public.usage_daily_rollups.error_count + EXCLUDED.error_count,
          input_tokens = public.usage_daily_rollups.input_tokens + EXCLUDED.input_tokens, output_tokens = public.usage_daily_rollups.output_tokens + EXCLUDED.output_tokens,
          cache_read_tokens = public.usage_daily_rollups.cache_read_tokens + EXCLUDED.cache_read_tokens, reasoning_tokens = public.usage_daily_rollups.reasoning_tokens + EXCLUDED.reasoning_tokens,
          customer_cost_atoms = public.usage_daily_rollups.customer_cost_atoms + EXCLUDED.customer_cost_atoms, supplier_cost_usd_atoms = public.usage_daily_rollups.supplier_cost_usd_atoms + EXCLUDED.supplier_cost_usd_atoms, subsidy_atoms = public.usage_daily_rollups.subsidy_atoms + EXCLUDED.subsidy_atoms
    `;
    const last = rows.at(-1)!;
    const watermark: UsageRollupWatermark = {
      last_commit_xid: last.commit_xid_int,
      last_id: last.id,
    };
    await tx`INSERT INTO public.platform_settings (key, value, updated_at) VALUES ('usage_rollup_watermark', ${tx.json(watermark)}, now()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`;
    return {
      processedRows: rows.length,
      upsertedBuckets: keys.length,
      watermark,
      hasMore: rows.length === batchLimit,
    };
  });
}

export async function drainUsageDailyRollups(db: SQL, batchLimit = 10_000) {
  let [totalProcessedRows, totalUpsertedBuckets] = [0, 0];
  let watermark: UsageRollupWatermark = { last_commit_xid: "0", last_id: NIL_UUID };
  for (;;) {
    const res = await refreshUsageDailyRollups(db, batchLimit);
    totalProcessedRows += res.processedRows;
    totalUpsertedBuckets += res.upsertedBuckets;
    watermark = res.watermark;
    if (!res.hasMore) return { totalProcessedRows, totalUpsertedBuckets, watermark };
  }
}
