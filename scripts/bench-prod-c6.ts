import { creditTopup, drainUsageDailyRollups } from "@gateway/billing";
import {
  dropArchivedUsageChargesMonth,
  exportUsageChargesMonth,
  fastUuidV7,
  prepareUsageChargesMonth,
  verifyUsageChargesArchive,
  type UsageChargesArchiveManifest,
} from "@gateway/db";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  formatConservationSummary,
  type IsolatedPgCluster,
  verifyConservationStrict,
} from "./bench-prod-runtime.ts";

export type C6Result = {
  readonly scenario: "C6";
  readonly cold_month: string;
  readonly inserted_rows: number;
  readonly usd_rows: number;
  readonly points_rows: number;
  readonly export_ms: number;
  readonly tampered_sha_rejected: boolean;
  readonly tampered_total_rejected: boolean;
  readonly tampered_rehashed_total_rejected: boolean;
  readonly tampered_rejection_rate: number;
  readonly verify_archive_ms: number;
  readonly detach_drop_total_ms: number;
  readonly detach_drop_sql_ms: number;
  readonly post_drop_i4_charge_drift_atoms: string;
  readonly post_drop_i4_refund_drift_atoms: string;
  readonly post_drop_rollup_cost_drift_atoms: string;
  readonly post_drop_rollup_rows_drift: number;
  readonly conservation: ReturnType<typeof formatConservationSummary>;
  readonly pass: boolean;
};

function computeColdMonth(monthsBack: number): string {
  const now = new Date();
  const dt = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - monthsBack, 1));
  const y = String(dt.getUTCFullYear()).padStart(4, "0");
  const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

async function assertRejects(fn: () => Promise<unknown>): Promise<boolean> {
  try {
    await fn();
    return false;
  } catch {
    return true;
  }
}

export async function runScenarioC6(pg: IsolatedPgCluster, tempDir: string): Promise<C6Result> {
  const dbName = "stg_v6_bench_c6";
  const { db } = await pg.createDatabase(dbName);
  const coldMonth = computeColdMonth(2);
  const usdRows = 50_000;
  const pointsRows = 50_000;
  const usdCostPerRow = 1_500n;
  const pointsCostPerRow = 250n;
  const supplierCostPerRow = 1_000n;

  try {
    await prepareUsageChargesMonth(db, coldMonth);

    const modelId = fastUuidV7();
    const channelId = fastUuidV7();
    const usdOrgId = fastUuidV7();
    const ptsOrgId = fastUuidV7();
    const usdKeyId = fastUuidV7();
    const ptsKeyId = fastUuidV7();

    await db`
      INSERT INTO public.models (id, public_id, display_name, provider_family, capabilities, context_window, max_output_tokens)
      VALUES (${modelId}::uuid, 'gpt-4o', 'GPT-4o', 'openai', ARRAY['chat'], 128000, 16384)
    `;
    await db`
      INSERT INTO public.channels (id, name, provider_preset, base_url, routing_policy, cost_multiplier_bps, priority, weight)
      VALUES (${channelId}::uuid, 'c6-channel', 'openai', 'http://127.0.0.1:19999/openai', '{}'::jsonb, 10000, 100, 100)
    `;
    await db`
      INSERT INTO public.organizations (id, slug, name, settlement_currency, referral_code, max_concurrency)
      VALUES
        (${usdOrgId}::uuid, 'c6-usd', 'C6 USD Org', 'USD', 'REFC6USD', 64),
        (${ptsOrgId}::uuid, 'c6-pts', 'C6 POINTS Org', 'POINTS', 'REFC6PTS', 64)
    `;
    await db`
      INSERT INTO public.wallets (organization_id, currency)
      VALUES
        (${usdOrgId}::uuid, 'USD'),
        (${ptsOrgId}::uuid, 'POINTS')
    `;
    await db`
      INSERT INTO public.api_keys (id, organization_id, name, key_prefix, key_hash)
      VALUES
        (${usdKeyId}::uuid, ${usdOrgId}::uuid, 'C6 USD Key', 'sk_c6_usd', 'hash_c6_usd'),
        (${ptsKeyId}::uuid, ${ptsOrgId}::uuid, 'C6 PTS Key', 'sk_c6_pts', 'hash_c6_pts')
    `;

    const usdTotalCost = BigInt(usdRows) * usdCostPerRow;
    const ptsTotalCost = BigInt(pointsRows) * pointsCostPerRow;
    await creditTopup(db, null, {
      organizationId: usdOrgId,
      cashAtoms: usdTotalCost + 10_000_000n,
      idempotencyKey: "c6-topup-usd",
    });
    await creditTopup(db, null, {
      organizationId: ptsOrgId,
      cashAtoms: ptsTotalCost + 10_000_000n,
      idempotencyKey: "c6-topup-pts",
    });

    const monthStartIso = `${coldMonth}-01T00:00:00.000Z`;
    await db.begin("isolation level read committed", async (tx) => {
      await tx`
        INSERT INTO public.usage_charges (
          id, request_id, created_at, organization_id, api_key_id, model_id, channel_id,
          operation, status, input_tokens, output_tokens, customer_currency,
          customer_cost_atoms, sub_deducted_atoms, grant_deducted_atoms, cash_deducted_atoms,
          supplier_cost_usd_atoms, fx_rate_snapshot, latency_ms, ttft_ms
        )
        SELECT
          gen_random_uuid(),
          gen_random_uuid(),
          (${monthStartIso}::timestamptz + ((g % 25) * INTERVAL '1 day') + ((g % 86400) * INTERVAL '1 second')),
          ${usdOrgId}::uuid,
          ${usdKeyId}::uuid,
          ${modelId}::uuid,
          ${channelId}::uuid,
          'chat',
          'SETTLED',
          12,
          8,
          'USD',
          ${usdCostPerRow.toString()}::bigint,
          0,
          0,
          ${usdCostPerRow.toString()}::bigint,
          ${supplierCostPerRow.toString()}::bigint,
          1,
          5,
          3
        FROM generate_series(1, ${usdRows}) AS g
      `;
      await tx`
        INSERT INTO public.usage_charges (
          id, request_id, created_at, organization_id, api_key_id, model_id, channel_id,
          operation, status, input_tokens, output_tokens, customer_currency,
          customer_cost_atoms, sub_deducted_atoms, grant_deducted_atoms, cash_deducted_atoms,
          supplier_cost_usd_atoms, fx_rate_snapshot, latency_ms, ttft_ms
        )
        SELECT
          gen_random_uuid(),
          gen_random_uuid(),
          (${monthStartIso}::timestamptz + ((g % 25) * INTERVAL '1 day') + ((g % 86400) * INTERVAL '1 second')),
          ${ptsOrgId}::uuid,
          ${ptsKeyId}::uuid,
          ${modelId}::uuid,
          ${channelId}::uuid,
          'chat',
          'SETTLED',
          12,
          8,
          'POINTS',
          ${pointsCostPerRow.toString()}::bigint,
          0,
          0,
          ${pointsCostPerRow.toString()}::bigint,
          ${supplierCostPerRow.toString()}::bigint,
          1000,
          5,
          3
        FROM generate_series(1, ${pointsRows}) AS g
      `;

      await tx`
        UPDATE public.wallets
        SET cash_atoms = cash_atoms - ${usdTotalCost.toString()}::bigint,
            balance_version = balance_version + 1,
            updated_at = now()
        WHERE organization_id = ${usdOrgId}::uuid
      `;
      await tx`
        UPDATE public.wallets
        SET cash_atoms = cash_atoms - ${ptsTotalCost.toString()}::bigint,
            balance_version = balance_version + 1,
            updated_at = now()
        WHERE organization_id = ${ptsOrgId}::uuid
      `;
      await tx`
        INSERT INTO public.wallet_transactions (
          id, organization_id, idempotency_key, kind, currency,
          sub_delta_atoms, grant_delta_atoms, cash_delta_atoms,
          grant_breakdown, reference_type, reference_id, balance_version
        )
        VALUES
          (
            ${fastUuidV7()}::uuid, ${usdOrgId}::uuid, 'c6-usage-batch-usd', 'USAGE_BATCH', 'USD',
            0, 0, ${(-usdTotalCost).toString()}::bigint, '[]'::jsonb, 'usage_batch', 'c6-usd', 2
          ),
          (
            ${fastUuidV7()}::uuid, ${ptsOrgId}::uuid, 'c6-usage-batch-pts', 'USAGE_BATCH', 'POINTS',
            0, 0, ${(-ptsTotalCost).toString()}::bigint, '[]'::jsonb, 'usage_batch', 'c6-pts', 2
          )
      `;
    });

    await drainUsageDailyRollups(db, 25_000);
    await verifyConservationStrict(db);

    const archiveDir = join(tempDir, "c6-archive");
    await mkdir(archiveDir, { recursive: true, mode: 0o700 });
    const exportStart = performance.now();
    const manifestPath = await exportUsageChargesMonth(db, coldMonth, archiveDir);
    const exportMs = Number((performance.now() - exportStart).toFixed(2));

    const originalManifest = (await Bun.file(manifestPath).json()) as UsageChargesArchiveManifest;

    const tamperedShaPath = join(archiveDir, "manifest-tampered-sha.json");
    await writeFile(
      tamperedShaPath,
      JSON.stringify({
        ...originalManifest,
        manifest_sha256: "0".repeat(64),
      }),
      { mode: 0o600 },
    );
    const tamperedShaRejected = await assertRejects(() =>
      dropArchivedUsageChargesMonth(db, tamperedShaPath),
    );

    const alteredAggs = originalManifest.currency_aggregates.map((agg, idx) =>
      idx === 0
        ? {
            ...agg,
            total_customer_cost_atoms: (BigInt(agg.total_customer_cost_atoms) + 1n).toString(),
          }
        : agg,
    );
    const tamperedTotalPath = join(archiveDir, "manifest-tampered-total.json");
    await writeFile(
      tamperedTotalPath,
      JSON.stringify({
        ...originalManifest,
        currency_aggregates: alteredAggs,
      }),
      { mode: 0o600 },
    );
    const tamperedTotalRejected = await assertRejects(() =>
      dropArchivedUsageChargesMonth(db, tamperedTotalPath),
    );

    const rehashedBody = {
      month: originalManifest.month,
      schema_version: originalManifest.schema_version,
      exported_at: originalManifest.exported_at,
      database: originalManifest.database,
      file: originalManifest.file,
      rows: originalManifest.rows,
      file_sha256: originalManifest.file_sha256,
      currency_aggregates: alteredAggs,
    };
    const rehashedSha = new Bun.CryptoHasher("sha256")
      .update(JSON.stringify(rehashedBody))
      .digest("hex");
    const tamperedRehashedPath = join(archiveDir, "manifest-tampered-rehashed.json");
    await writeFile(
      tamperedRehashedPath,
      JSON.stringify({
        ...rehashedBody,
        manifest_sha256: rehashedSha,
      }),
      { mode: 0o600 },
    );
    const tamperedRehashedTotalRejected = await assertRejects(() =>
      dropArchivedUsageChargesMonth(db, tamperedRehashedPath),
    );

    const verifyStart = performance.now();
    await verifyUsageChargesArchive(manifestPath);
    const verifyArchiveMs = Number((performance.now() - verifyStart).toFixed(2));

    const dropStart = performance.now();
    const dropRes = await dropArchivedUsageChargesMonth(db, manifestPath);
    const totalDropCallMs = Number((performance.now() - dropStart).toFixed(2));
    const detachDropSqlMs = Number(Math.max(0, totalDropCallMs - verifyArchiveMs).toFixed(2));
    if (!dropRes.dropped || dropRes.charge_rows !== usdRows + pointsRows) {
      throw new Error(`Unexpected C6 drop result: ${JSON.stringify(dropRes)}`);
    }

    const [partCheck] = await db<{ reg: string | null; live_rows: string }[]>`
      SELECT
        to_regclass(${`public.usage_charges_${coldMonth.replace("-", "")}`})::text AS reg,
        count(*)::bigint::text AS live_rows
      FROM public.usage_charges
    `;
    if (partCheck?.reg !== null || Number(partCheck?.live_rows ?? "1") !== 0) {
      throw new Error(
        `Expected cold partition to be dropped cleanly: ${JSON.stringify(partCheck)}`,
      );
    }

    const conservation = await verifyConservationStrict(db);

    const [rollupCheck] = await db<
      {
        rollup_cost: string;
        archived_cost: string;
        rollup_rows: string;
        archived_rows: string;
      }[]
    >`
      SELECT
        coalesce((SELECT sum(customer_cost_atoms)::bigint FROM public.usage_daily_rollups), 0)::text AS rollup_cost,
        coalesce((SELECT sum(total_customer_cost_atoms)::bigint FROM public.usage_charges_archived_months WHERE month_start = ${`${coldMonth}-01`}::date), 0)::text AS archived_cost,
        coalesce((SELECT sum(request_count)::bigint FROM public.usage_daily_rollups), 0)::text AS rollup_rows,
        coalesce((SELECT sum(charge_rows)::bigint FROM public.usage_charges_archived_months WHERE month_start = ${`${coldMonth}-01`}::date), 0)::text AS archived_rows
    `;

    const rollupCostDrift =
      BigInt(rollupCheck?.rollup_cost ?? "0") - BigInt(rollupCheck?.archived_cost ?? "0");
    const absCostDrift = rollupCostDrift < 0n ? -rollupCostDrift : rollupCostDrift;
    const rollupRowsDrift = Math.abs(
      Number(rollupCheck?.rollup_rows ?? "0") - Number(rollupCheck?.archived_rows ?? "0"),
    );

    const rejectedCount =
      (tamperedShaRejected ? 1 : 0) +
      (tamperedTotalRejected ? 1 : 0) +
      (tamperedRehashedTotalRejected ? 1 : 0);
    const tamperedRejectionRate = rejectedCount / 3;

    const pass =
      totalDropCallMs <= 500 &&
      detachDropSqlMs <= 500 &&
      tamperedShaRejected &&
      tamperedTotalRejected &&
      tamperedRehashedTotalRejected &&
      conservation.ok &&
      conservation.i4ChargeDriftAtoms === 0n &&
      conservation.i4RefundDriftAtoms === 0n &&
      conservation.i4DuplicateRequestIds === 0 &&
      absCostDrift === 0n &&
      rollupRowsDrift === 0;

    return {
      scenario: "C6",
      cold_month: coldMonth,
      inserted_rows: usdRows + pointsRows,
      usd_rows: usdRows,
      points_rows: pointsRows,
      export_ms: exportMs,
      tampered_sha_rejected: tamperedShaRejected,
      tampered_total_rejected: tamperedTotalRejected,
      tampered_rehashed_total_rejected: tamperedRehashedTotalRejected,
      tampered_rejection_rate: tamperedRejectionRate,
      verify_archive_ms: verifyArchiveMs,
      detach_drop_total_ms: totalDropCallMs,
      detach_drop_sql_ms: detachDropSqlMs,
      post_drop_i4_charge_drift_atoms: conservation.i4ChargeDriftAtoms.toString(),
      post_drop_i4_refund_drift_atoms: conservation.i4RefundDriftAtoms.toString(),
      post_drop_rollup_cost_drift_atoms: absCostDrift.toString(),
      post_drop_rollup_rows_drift: rollupRowsDrift,
      conservation: formatConservationSummary(conservation),
      pass,
    };
  } finally {
    await db.close({ timeout: 2 }).catch(() => undefined);
    await pg.dropDatabase(dbName).catch(() => undefined);
  }
}
