import { isIP } from "node:net";
import type { SQL } from "bun";
import { SERVICE_POINTS } from "@gateway/kernel";
import {
  deterministicUuid,
  inferOperationFromPathOrModel,
  quotaToPointsAtoms,
  quotaToUsdAtoms,
} from "./lib.ts";
import { toIsoDate } from "./accounts.ts";

const MAX_INT4 = 2_147_483_647;

export function validClientIp(raw: string | null | undefined): string | null {
  const s = (raw ?? "").trim();
  if (!s) return null;
  return isIP(s) !== 0 ? s : null;
}

export function parseDurationMs(rawSeconds: string | number | null | undefined): number {
  const sec = Number(rawSeconds ?? 0);
  if (!Number.isFinite(sec) || sec <= 0) return 0;
  return Math.min(MAX_INT4, Math.round(sec * 1000));
}

function parseCacheTokens(rawOther: string | null): { cachedInput: bigint; cacheWrite: bigint } {
  let cachedInput = 0n;
  let cacheWrite = 0n;
  if (!rawOther) return { cachedInput, cacheWrite };
  try {
    const parsed = JSON.parse(rawOther) as Record<string, unknown>;
    if (typeof parsed.cache_tokens === "number" && parsed.cache_tokens > 0) {
      cachedInput = BigInt(Math.trunc(parsed.cache_tokens));
    }
    if (typeof parsed.cache_creation_tokens === "number" && parsed.cache_creation_tokens > 0) {
      cacheWrite = BigInt(Math.trunc(parsed.cache_creation_tokens));
    }
  } catch {
    void 0;
  }
  return { cachedInput, cacheWrite };
}

export async function migrateRequestHistoryAndRollups(deps: {
  src: SQL;
  ledgerDb: SQL;
  consoleDb: SQL;
  teamBaByTeamId: Map<string, string>;
  personalBaBySourceUserId: Map<number, string>;
  personalOrgBySourceUserId: Map<number, string>;
  personalKeyIdByTokenId: Map<number, string>;
  channelUuidBySourceId: Map<number, string>;
  channelNameBySourceId: Map<number, string>;
}): Promise<{
  requestLogsMigrated: number;
  usageEventsMigrated: number;
  usageEventsInserted: number;
}> {
  const {
    src,
    ledgerDb,
    consoleDb,
    teamBaByTeamId,
    personalBaBySourceUserId,
    personalOrgBySourceUserId,
    personalKeyIdByTokenId,
    channelUuidBySourceId,
    channelNameBySourceId,
  } = deps;

  const teamRequestRows = await src<
    Array<{
      request_id: string;
      status: string;
      charged_quota: string;
      created_at: Date;
      team_id: string;
      member_id: string;
      key_id: string;
      model: string;
      prompt_tokens: string | null;
      completion_tokens: string | null;
      channel_id: number | null;
      log_use_time: string | null;
      log_ip: string | null;
      log_other: string | null;
      log_prompt_tokens: string | null;
      log_completion_tokens: string | null;
    }>
  >`
    SELECT
      f.request_id::text,
      f.status,
      f.charged_quota::text,
      f.created_at,
      r.team_id::text,
      r.member_id::text,
      kr.key_id::text,
      kr.model,
      dr.prompt_tokens::text,
      dr.completion_tokens::text,
      COALESCE(ti.channel_id, l.channel_id)::int AS channel_id,
      l.use_time::text AS log_use_time,
      l.ip AS log_ip,
      l.other AS log_other,
      l.prompt_tokens::text AS log_prompt_tokens,
      l.completion_tokens::text AS log_completion_tokens
    FROM public.oneaster_team_billing_finalizations f
    JOIN public.oneaster_team_billing_reservations r ON r.request_id = f.request_id
    JOIN public.oneaster_team_key_reservations kr ON kr.request_id = f.request_id
    LEFT JOIN public.oneaster_team_dispatch_results dr ON dr.request_id = f.request_id
    LEFT JOIN public.oneaster_team_text_intents ti ON ti.request_id = f.request_id
    LEFT JOIN LATERAL (
      SELECT channel_id, use_time, ip, other, prompt_tokens, completion_tokens
      FROM public.logs
      WHERE request_id = f.request_id::text AND type = 2
      LIMIT 1
    ) l ON true
    ORDER BY f.created_at
  `;

  let requestLogsMigrated = 0;
  let usageEventsMigrated = 0;
  const insertedEventIds: string[] = [];

  for (const row of teamRequestRows) {
    const baId = teamBaByTeamId.get(row.team_id);
    if (!baId) continue;
    const operation = inferOperationFromPathOrModel(null, row.model);
    const channelUuid = row.channel_id ? (channelUuidBySourceId.get(row.channel_id) ?? null) : null;
    const channelName = row.channel_id ? (channelNameBySourceId.get(row.channel_id) ?? null) : null;
    const durationMs = parseDurationMs(row.log_use_time);
    const settled = row.status === "settled";
    const ip = validClientIp(row.log_ip);

    await ledgerDb`
      INSERT INTO public.inference_request_logs (
        request_id, client_ip, billing_account_id, started_at, duration_ms,
        operation, model, channel, channel_id, failure_kind, status,
        api_key_id, enterprise_member_id, tags, attempts, diagnostics
      )
      VALUES (
        ${row.request_id}::uuid, ${ip}::inet, ${baId}::uuid, ${row.created_at}, ${durationMs},
        ${operation}, ${row.model}, ${channelName}, ${channelUuid}::uuid,
        ${settled ? null : "upstream_error"}, ${settled ? 200 : 502},
        ${row.key_id}::uuid, ${row.member_id}::uuid,
        ${["migrated:oneaster-team"]}::text[], '[]'::jsonb,
        ${JSON.stringify({ business_output: settled, migrated_from: "oneaster_team" })}::text::jsonb
      )
      ON CONFLICT (request_id) DO NOTHING
    `;
    requestLogsMigrated++;

    if (!settled) continue;

    const { cachedInput, cacheWrite } = parseCacheTokens(row.log_other);
    const inputTokens = BigInt(row.prompt_tokens ?? row.log_prompt_tokens ?? "0");
    const outputTokens = BigInt(row.completion_tokens ?? row.log_completion_tokens ?? "0");
    const quota = BigInt(row.charged_quota);
    const eventId = deterministicUuid(`usage-event:team:${row.request_id}`);

    const inserted = await consoleDb<{ event_id: string }[]>`
      INSERT INTO public.usage_events (
        event_id, kind, request_id, billing_account_id, org_id, api_key_id,
        model, operation, channel_id, outcome, currency,
        customer_atoms, supplier_cost_atoms,
        input_tokens, output_tokens, cached_input_tokens, cache_write_tokens, reasoning_tokens,
        payload, occurred_at
      )
      VALUES (
        ${eventId}::uuid, 'billing.settled', ${row.request_id}::uuid, ${baId}::uuid,
        ${row.team_id}::uuid, ${row.key_id}::uuid, ${row.model}, ${operation},
        ${channelUuid}::uuid, 'SETTLED', ${SERVICE_POINTS},
        ${quotaToPointsAtoms(quota).toString()}::numeric,
        ${quotaToUsdAtoms(quota).toString()}::numeric,
        ${inputTokens.toString()}::numeric, ${outputTokens.toString()}::numeric,
        ${cachedInput.toString()}::numeric, ${cacheWrite.toString()}::numeric, 0,
        ${JSON.stringify({ migrated_from: "oneaster_team", enterprise_member_id: row.member_id })}::text::jsonb,
        ${row.created_at}
      )
      ON CONFLICT (event_id) DO NOTHING
      RETURNING event_id::text
    `;
    if (inserted[0]) insertedEventIds.push(inserted[0].event_id);
    usageEventsMigrated++;
  }

  const personalLogRows = await src<
    Array<{
      id: number;
      user_id: number;
      created_at: string;
      model_name: string;
      quota: string;
      prompt_tokens: string;
      completion_tokens: string;
      use_time: string;
      channel_id: number;
      channel_name: string | null;
      token_id: number;
      ip: string | null;
      other: string | null;
    }>
  >`
    SELECT
      id::int, user_id::int, created_at::text, model_name, quota::text,
      prompt_tokens::text, completion_tokens::text, use_time::text,
      channel_id::int, channel_name, token_id::int, ip, other
    FROM public.logs
    WHERE type = 2
      AND user_id NOT IN (SELECT user_id FROM public.oneaster_team_billing_accounts)
    ORDER BY id
  `;

  for (const row of personalLogRows) {
    const baId = personalBaBySourceUserId.get(row.user_id);
    const orgId = personalOrgBySourceUserId.get(row.user_id);
    if (!baId || !orgId)
      throw new Error(`Missing personal billing account for consumption log ${row.id}`);
    const reqUuid = deterministicUuid(`personal-log-req:${row.id}`);
    const eventId = deterministicUuid(`usage-event:personal:${row.id}`);
    const startedAt = toIsoDate(row.created_at);
    const model = row.model_name || "unknown";
    const operation = inferOperationFromPathOrModel(null, model);
    const channelUuid =
      row.channel_id > 0 ? (channelUuidBySourceId.get(row.channel_id) ?? null) : null;
    const channelName =
      (row.channel_id > 0 ? channelNameBySourceId.get(row.channel_id) : null) ??
      (row.channel_name || null);
    const apiKeyUuid = row.token_id > 0 ? (personalKeyIdByTokenId.get(row.token_id) ?? null) : null;
    const durationMs = parseDurationMs(row.use_time);
    const ip = validClientIp(row.ip);

    await ledgerDb`
      INSERT INTO public.inference_request_logs (
        request_id, client_ip, billing_account_id, started_at, duration_ms,
        operation, model, channel, channel_id, status,
        api_key_id, tags, attempts, diagnostics
      )
      VALUES (
        ${reqUuid}::uuid, ${ip}::inet, ${baId}::uuid, ${startedAt}, ${durationMs},
        ${operation}, ${model}, ${channelName}, ${channelUuid}::uuid, 200,
        ${apiKeyUuid}::uuid, ${["migrated:oneaster-personal"]}::text[], '[]'::jsonb,
        ${JSON.stringify({ business_output: true, migrated_from: "oneaster_logs", source_log_id: row.id })}::text::jsonb
      )
      ON CONFLICT (request_id) DO NOTHING
    `;
    requestLogsMigrated++;

    const { cachedInput, cacheWrite } = parseCacheTokens(row.other);
    const quota = BigInt(row.quota);
    const inserted = await consoleDb<{ event_id: string }[]>`
      INSERT INTO public.usage_events (
        event_id, kind, request_id, billing_account_id, org_id, api_key_id,
        model, operation, channel_id, outcome, currency,
        customer_atoms, supplier_cost_atoms,
        input_tokens, output_tokens, cached_input_tokens, cache_write_tokens, reasoning_tokens,
        payload, occurred_at
      )
      VALUES (
        ${eventId}::uuid, 'billing.settled', ${reqUuid}::uuid, ${baId}::uuid,
        ${orgId}::uuid, ${apiKeyUuid}::uuid, ${model}, ${operation},
        ${channelUuid}::uuid, 'SETTLED', ${SERVICE_POINTS},
        ${quotaToPointsAtoms(quota).toString()}::numeric,
        ${quotaToUsdAtoms(quota).toString()}::numeric,
        ${BigInt(row.prompt_tokens || "0").toString()}::numeric,
        ${BigInt(row.completion_tokens || "0").toString()}::numeric,
        ${cachedInput.toString()}::numeric, ${cacheWrite.toString()}::numeric, 0,
        ${JSON.stringify({ migrated_from: "oneaster_logs", source_log_id: row.id })}::text::jsonb,
        ${startedAt}
      )
      ON CONFLICT (event_id) DO NOTHING
      RETURNING event_id::text
    `;
    if (inserted[0]) insertedEventIds.push(inserted[0].event_id);
    usageEventsMigrated++;
  }

  if (insertedEventIds.length > 0) {
    await consoleDb.begin(async (tx) => {
      await tx`
        INSERT INTO public.usage_hourly_rollups (
          bucket_hour, billing_account_id, api_key_id, model, operation, currency,
          request_count, customer_atoms, supplier_cost_atoms,
          input_tokens, output_tokens, cached_input_tokens, cache_write_tokens, reasoning_tokens
        )
        SELECT
          date_trunc('hour', occurred_at AT TIME ZONE 'UTC') AT TIME ZONE 'UTC',
          billing_account_id, COALESCE(api_key_id::text, ''), model, operation, currency,
          count(*) FILTER (WHERE kind = 'billing.settled')::bigint,
          sum(customer_atoms), sum(supplier_cost_atoms),
          sum(input_tokens), sum(output_tokens), sum(cached_input_tokens),
          sum(cache_write_tokens), sum(reasoning_tokens)
        FROM public.usage_events
        WHERE event_id = ANY(${insertedEventIds}::uuid[])
          AND kind IN ('billing.settled', 'billing.refunded', 'billing.adjusted')
          AND billing_account_id IS NOT NULL
          AND model IS NOT NULL
          AND operation IS NOT NULL
        GROUP BY 1, 2, 3, 4, 5, 6
        ON CONFLICT (bucket_hour, billing_account_id, api_key_id, model, operation, currency)
        DO UPDATE SET
          request_count = usage_hourly_rollups.request_count + EXCLUDED.request_count,
          customer_atoms = usage_hourly_rollups.customer_atoms + EXCLUDED.customer_atoms,
          supplier_cost_atoms = usage_hourly_rollups.supplier_cost_atoms + EXCLUDED.supplier_cost_atoms,
          input_tokens = usage_hourly_rollups.input_tokens + EXCLUDED.input_tokens,
          output_tokens = usage_hourly_rollups.output_tokens + EXCLUDED.output_tokens,
          cached_input_tokens = usage_hourly_rollups.cached_input_tokens + EXCLUDED.cached_input_tokens,
          cache_write_tokens = usage_hourly_rollups.cache_write_tokens + EXCLUDED.cache_write_tokens,
          reasoning_tokens = usage_hourly_rollups.reasoning_tokens + EXCLUDED.reasoning_tokens
      `;
      await tx`
        INSERT INTO public.usage_daily_rollups (
          bucket_day, billing_account_id, api_key_id, model, operation, currency,
          request_count, customer_atoms, supplier_cost_atoms,
          input_tokens, output_tokens, cached_input_tokens, cache_write_tokens, reasoning_tokens
        )
        SELECT
          (occurred_at AT TIME ZONE 'UTC')::date,
          billing_account_id, COALESCE(api_key_id::text, ''), model, operation, currency,
          count(*) FILTER (WHERE kind = 'billing.settled')::bigint,
          sum(customer_atoms), sum(supplier_cost_atoms),
          sum(input_tokens), sum(output_tokens), sum(cached_input_tokens),
          sum(cache_write_tokens), sum(reasoning_tokens)
        FROM public.usage_events
        WHERE event_id = ANY(${insertedEventIds}::uuid[])
          AND kind IN ('billing.settled', 'billing.refunded', 'billing.adjusted')
          AND billing_account_id IS NOT NULL
          AND model IS NOT NULL
          AND operation IS NOT NULL
        GROUP BY 1, 2, 3, 4, 5, 6
        ON CONFLICT (bucket_day, billing_account_id, api_key_id, model, operation, currency)
        DO UPDATE SET
          request_count = usage_daily_rollups.request_count + EXCLUDED.request_count,
          customer_atoms = usage_daily_rollups.customer_atoms + EXCLUDED.customer_atoms,
          supplier_cost_atoms = usage_daily_rollups.supplier_cost_atoms + EXCLUDED.supplier_cost_atoms,
          input_tokens = usage_daily_rollups.input_tokens + EXCLUDED.input_tokens,
          output_tokens = usage_daily_rollups.output_tokens + EXCLUDED.output_tokens,
          cached_input_tokens = usage_daily_rollups.cached_input_tokens + EXCLUDED.cached_input_tokens,
          cache_write_tokens = usage_daily_rollups.cache_write_tokens + EXCLUDED.cache_write_tokens,
          reasoning_tokens = usage_daily_rollups.reasoning_tokens + EXCLUDED.reasoning_tokens
      `;
    });
  }

  return {
    requestLogsMigrated,
    usageEventsMigrated,
    usageEventsInserted: insertedEventIds.length,
  };
}
