import type { QuotaGuard } from "@gateway/billing";
import {
  fastUuidV7,
  type ChannelForcedStatus,
  type ChannelHealthEventKind,
  type ChannelRoutingPolicy,
  type ChannelSoftBudgetWindow,
} from "@gateway/db";
import {
  convertAtomsByActiveFx,
  DEFAULT_CURRENCY_DECIMALS,
  type ActiveFxRateEntry,
  type CurrencyDecimalsMap,
} from "@gateway/kernel";
import {
  buildChannelProbeSpec,
  fetchProviderBalance,
  testChannelConnection,
} from "@gateway/providers";
import { decryptWithKeyring, safeFetch, type EncryptionKeyring } from "@gateway/runtime";
import type { SQL } from "bun";
import { signAlertPayload } from "./alerts-and-mail-job.ts";

export type ConfigInvalidator = (reason: string) => Promise<void>;

export type ChannelHealthJobOptions = {
  readonly keyring: EncryptionKeyring | null;
  readonly quotaGuard: QuotaGuard | null;
  readonly invalidateConfig?: ConfigInvalidator | undefined;
  readonly alertWebhookUrl?: string | undefined;
  readonly alertSigningSecret?: string | undefined;
  readonly allowPrivateWebhooks?: boolean | undefined;
  readonly privateWebhookCidrs?: readonly string[] | undefined;
  readonly allowPrivateUpstream?: boolean | undefined;
  readonly privateUpstreamCidrs?: readonly string[] | undefined;
  readonly probeTimeoutMs?: number | undefined;
  readonly balanceRefreshIntervalMs?: number | undefined;
  readonly healthEventRetentionDays?: number | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
};

export type ChannelHealthJobSummary = {
  readonly keysProbed: number;
  readonly keysRecovered: number;
  readonly channelsBudgetChecked: number;
  readonly channelsAutoDisabled: number;
  readonly disabledChannelIds: readonly string[];
  readonly expiredOverridesCleaned: number;
  readonly prunedHealthEvents: number;
  readonly balancesRefreshed: number;
};

type CooledKeyRow = {
  key_id: string;
  channel_id: string;
  encrypted_secret: string;
  cooldown_until: string;
  provider_preset: string;
  base_url: string;
  routing_policy: ChannelRoutingPolicy | string | null;
};

type SoftBudgetChannelRow = {
  id: string;
  name: string;
  soft_budget_usd_atoms: string;
  soft_budget_currency?: string | null | undefined;
  soft_budget_window: ChannelSoftBudgetWindow;
};

type SpendSumRow = {
  spent_usd_atoms: string;
};

type CurrencySpendGroupRow = {
  supplier_currency: string;
  supplier_cost_atoms: string;
  supplier_cost_usd_atoms: string;
};

type ActiveFxRow = ActiveFxRateEntry;

type ExpiredOverrideRow = {
  channel_id: string;
  forced_status: ChannelForcedStatus;
  reason: string | null;
};

type BalanceRefreshCandidateRow = {
  channel_id: string;
  provider_preset: string;
  base_url: string;
  routing_policy: ChannelRoutingPolicy | string | null;
  key_id: string;
  encrypted_secret: string;
};

const DEFAULT_BALANCE_REFRESH_INTERVAL_MS = 5 * 60_000;
const DEFAULT_HEALTH_EVENT_RETENTION_DAYS = 30;
const DEFAULT_HEALTH_EVENT_PRUNE_BATCH = 5_000;
const DEFAULT_HEALTH_EVENT_PRUNE_MAX_BATCHES = 10;

function asJsonParam(db: SQL, value: Record<string, unknown>): unknown {
  return typeof db.json === "function" ? db.json(value) : value;
}

function parsePolicy(raw: ChannelRoutingPolicy | string | null): Record<string, unknown> {
  if (!raw) return {};
  if (typeof raw === "string") {
    try {
      const parsed: unknown = JSON.parse(raw);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }
  return raw as Record<string, unknown>;
}

async function insertChannelHealthEvent(
  db: SQL,
  entry: {
    readonly channelId: string;
    readonly channelKeyId?: string | null | undefined;
    readonly eventType: ChannelHealthEventKind;
    readonly httpStatus?: number | null | undefined;
    readonly latencyMs?: number | null | undefined;
    readonly errorCode?: string | null | undefined;
    readonly detail?: Record<string, unknown> | undefined;
  },
): Promise<void> {
  const id = fastUuidV7();
  await db`
    INSERT INTO public.channel_health_events (
      id, channel_id, channel_key_id, event_type, http_status, latency_ms, error_code, detail
    )
    VALUES (
      ${id}::uuid,
      ${entry.channelId}::uuid,
      ${entry.channelKeyId ?? null}::uuid,
      ${entry.eventType},
      ${entry.httpStatus ?? null},
      ${entry.latencyMs ?? null},
      ${entry.errorCode ?? null},
      ${asJsonParam(db, entry.detail ?? {})}
    )
  `.catch(() => undefined);
}

export async function probeCooledDownKeys(
  db: SQL,
  options: ChannelHealthJobOptions,
): Promise<{ keysProbed: number; keysRecovered: number }> {
  const rows = await db<CooledKeyRow[]>`
    SELECT
      k.id AS key_id,
      k.channel_id,
      k.encrypted_secret,
      to_char(k.cooldown_until AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cooldown_until,
      c.provider_preset,
      c.base_url,
      c.routing_policy
    FROM public.channel_keys k
    JOIN public.channels c ON c.id = k.channel_id
    WHERE k.enabled = true
      AND c.enabled = true
      AND k.cooldown_until IS NOT NULL
      AND k.cooldown_until <= now()
    ORDER BY k.cooldown_until ASC, k.id ASC
    LIMIT 64
  `;
  if (rows.length === 0) return { keysProbed: 0, keysRecovered: 0 };

  const timeoutMs = options.probeTimeoutMs ?? 5_000;
  const nowMs = Date.now();
  let keysProbed = 0;
  let keysRecovered = 0;

  for (const row of rows) {
    const cooldownMs = Date.parse(row.cooldown_until);
    const expired = Number.isFinite(cooldownMs) && cooldownMs <= nowMs;
    let recovered = false;
    let decryptFailed = false;

    if (options.keyring) {
      let secret: string | null = null;
      try {
        secret = decryptWithKeyring(
          row.encrypted_secret,
          options.keyring,
          `channel_key:${row.channel_id}:${row.key_id}`,
        );
      } catch (error) {
        decryptFailed = true;
        console.error(
          JSON.stringify({
            service: "worker",
            event: "channel_key_decrypt_failed",
            channel_id: row.channel_id,
            key_id: row.key_id,
            error: error instanceof Error ? error.message : String(error),
          }),
        );
      }
      if (!decryptFailed) {
        const policy = parsePolicy(row.routing_policy);
        const target =
          secret !== null
            ? buildChannelProbeSpec({
                providerPreset: row.provider_preset,
                baseUrl: row.base_url,
                routingPolicy: policy,
                secret,
              })
            : null;
        if (target && secret !== null) {
          keysProbed += 1;
          try {
            const probeResult = await testChannelConnection({
              providerPreset: row.provider_preset,
              baseUrl: row.base_url,
              routingPolicy: policy,
              secret,
              allowPrivateUpstream: options.allowPrivateUpstream ?? false,
              privateUpstreamCidrs: options.privateUpstreamCidrs ?? [],
              timeoutMs,
              fetchImpl: options.fetchImpl,
            });
            recovered = probeResult.ok;
            await insertChannelHealthEvent(db, {
              channelId: row.channel_id,
              channelKeyId: row.key_id,
              eventType: probeResult.ok ? "PROBE_OK" : "PROBE_FAIL",
              httpStatus: probeResult.http_status,
              latencyMs: probeResult.latency_ms,
              errorCode: probeResult.error_code,
              detail: {
                source: "worker_probe",
                recovered: probeResult.ok,
                error_message: probeResult.error_message,
              },
            });
          } catch (error) {
            recovered = false;
            await insertChannelHealthEvent(db, {
              channelId: row.channel_id,
              channelKeyId: row.key_id,
              eventType: "PROBE_FAIL",
              errorCode: "probe_blocked",
              detail: {
                source: "worker_probe",
                recovered: false,
                error_message: error instanceof Error ? error.message : String(error),
              },
            });
          }
        } else {
          recovered = expired;
        }
      }
    } else {
      recovered = expired;
    }

    if (recovered && !decryptFailed) {
      const updated = await db<{ id: string }[]>`
        UPDATE public.channel_keys
        SET cooldown_until = NULL, consecutive_failures = 0, last_error_code = NULL
        WHERE id = ${row.key_id}::uuid
          AND cooldown_until = ${row.cooldown_until}::timestamptz
        RETURNING id
      `;
      if (updated.length > 0) keysRecovered += 1;
    }
  }

  if (keysRecovered > 0) {
    await options.invalidateConfig?.("channel_keys_recovered");
  }
  return { keysProbed, keysRecovered };
}

export async function cleanupExpiredRuntimeOverrides(
  db: SQL,
  options: ChannelHealthJobOptions,
): Promise<number> {
  const deleted = await db<ExpiredOverrideRow[]>`
    DELETE FROM public.channel_runtime_overrides
    WHERE expires_at IS NOT NULL AND expires_at <= now()
    RETURNING channel_id, forced_status, reason
  `;
  if (deleted.length === 0) return 0;

  for (const row of deleted) {
    await insertChannelHealthEvent(db, {
      channelId: row.channel_id,
      eventType: "RUNTIME_OVERRIDE",
      detail: {
        expired: true,
        previous_forced_status: row.forced_status,
        reason: row.reason,
      },
    });
  }
  await options.invalidateConfig?.("channel_runtime_overrides_expired");
  return deleted.length;
}

export async function pruneOldChannelHealthEvents(
  db: SQL,
  retentionDays = DEFAULT_HEALTH_EVENT_RETENTION_DAYS,
  batchSize = DEFAULT_HEALTH_EVENT_PRUNE_BATCH,
  maxBatches = DEFAULT_HEALTH_EVENT_PRUNE_MAX_BATCHES,
): Promise<number> {
  const safeDays = Math.max(1, Math.min(365, Math.trunc(retentionDays)));
  const safeBatch = Math.max(1, Math.min(50_000, Math.trunc(batchSize)));
  const safeMaxBatches = Math.max(1, Math.min(100, Math.trunc(maxBatches)));
  let totalDeleted = 0;
  for (let i = 0; i < safeMaxBatches; i++) {
    const deleted = await db<{ id: string }[]>`
      DELETE FROM public.channel_health_events
      WHERE id IN (
        SELECT id
        FROM public.channel_health_events
        WHERE created_at < now() - make_interval(days => ${safeDays})
        ORDER BY created_at ASC, id ASC
        LIMIT ${safeBatch}
      )
      RETURNING id
    `;
    totalDeleted += deleted.length;
    if (deleted.length < safeBatch) break;
  }
  return totalDeleted;
}

export async function refreshChannelBalances(
  db: SQL,
  options: ChannelHealthJobOptions,
): Promise<number> {
  if (!options.keyring) return 0;
  const intervalMs = options.balanceRefreshIntervalMs ?? DEFAULT_BALANCE_REFRESH_INTERVAL_MS;
  const intervalSec = Math.max(1, Math.trunc(intervalMs / 1000));
  const candidates = await db<BalanceRefreshCandidateRow[]>`
    SELECT
      c.id AS channel_id,
      c.provider_preset,
      c.base_url,
      c.routing_policy,
      k.id AS key_id,
      k.encrypted_secret
    FROM public.channels c
    JOIN LATERAL (
      SELECT id, encrypted_secret
      FROM public.channel_keys
      WHERE channel_id = c.id AND enabled = true
      ORDER BY weight DESC, created_at ASC
      LIMIT 1
    ) k ON true
    WHERE c.enabled = true
      AND (
        c.upstream_balance_snapshot IS NULL
        OR (c.upstream_balance_snapshot ->> 'checked_at') IS NULL
        OR (
          coalesce(c.upstream_balance_snapshot ->> 'status', '') <> 'unsupported'
          AND (c.upstream_balance_snapshot ->> 'checked_at')::timestamptz
              <= now() - make_interval(secs => ${intervalSec})
        )
        OR (
          (c.upstream_balance_snapshot ->> 'status') = 'unsupported'
          AND (c.upstream_balance_snapshot ->> 'checked_at')::timestamptz
              <= now() - interval '24 hours'
        )
      )
    ORDER BY c.id ASC
    LIMIT 32
  `;
  if (candidates.length === 0) return 0;

  let refreshed = 0;
  for (const row of candidates) {
    let secret: string;
    try {
      secret = decryptWithKeyring(
        row.encrypted_secret,
        options.keyring,
        `channel_key:${row.channel_id}:${row.key_id}`,
      );
    } catch {
      continue;
    }
    try {
      const snapshot = await fetchProviderBalance({
        providerPreset: row.provider_preset,
        baseUrl: row.base_url,
        routingPolicy: parsePolicy(row.routing_policy),
        secret,
        allowPrivateUpstream: options.allowPrivateUpstream ?? false,
        privateUpstreamCidrs: options.privateUpstreamCidrs ?? [],
        timeoutMs: options.probeTimeoutMs ?? 5_000,
        fetchImpl: options.fetchImpl,
      });
      await db`
        UPDATE public.channels
        SET upstream_balance_snapshot = ${asJsonParam(db, snapshot as unknown as Record<string, unknown>)}
        WHERE id = ${row.channel_id}::uuid
      `;
      refreshed += 1;
    } catch {
      continue;
    }
  }
  return refreshed;
}

async function sendSoftBudgetAlert(
  webhookUrl: string,
  payload: Record<string, unknown>,
  options: {
    readonly allowPrivate: boolean;
    readonly privateCidrs: readonly string[];
    readonly signingSecret?: string | undefined;
    readonly fetchImpl?: typeof fetch | undefined;
  },
): Promise<void> {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(webhookUrl);
  } catch {
    return;
  }
  if (!options.allowPrivate && parsedUrl.protocol !== "https:") {
    return;
  }
  const rawBody = JSON.stringify(payload);
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (options.signingSecret) {
    const signature = signAlertPayload(rawBody, options.signingSecret);
    headers["x-stg-signature"] = signature;
    headers["x-stg-alert-signature"] = signature;
  }
  const send = options.fetchImpl;
  await safeFetch(
    parsedUrl,
    {
      method: "POST",
      headers,
      body: rawBody,
      signal: AbortSignal.timeout(5_000),
    },
    options.allowPrivate,
    options.privateCidrs,
    send ? (url, init) => send(url, init) : fetch,
  )
    .then((res) => res.body?.cancel().catch(() => undefined))
    .catch(() => undefined);
}

export async function checkChannelSoftBudgets(
  db: SQL,
  options: ChannelHealthJobOptions,
): Promise<{
  channelsBudgetChecked: number;
  channelsAutoDisabled: number;
  disabledChannelIds: string[];
}> {
  const channels = await db<SoftBudgetChannelRow[]>`
    SELECT id, name, soft_budget_usd_atoms::text, soft_budget_currency, soft_budget_window
    FROM public.channels
    WHERE enabled = true
      AND soft_budget_usd_atoms IS NOT NULL
      AND soft_budget_window IS NOT NULL
    ORDER BY id ASC
  `;
  if (channels.length === 0) {
    return { channelsBudgetChecked: 0, channelsAutoDisabled: 0, disabledChannelIds: [] };
  }

  const needsFx = channels.some((ch) => (ch.soft_budget_currency ?? "USD") !== "USD");
  let fxRows: ActiveFxRow[] = [];
  let decimalsMap: CurrencyDecimalsMap = { ...DEFAULT_CURRENCY_DECIMALS };
  if (needsFx) {
    const [fx, curs] = await Promise.all([
      db<ActiveFxRow[]>`
        SELECT base_currency, quote_currency, rate_numerator::text, rate_denominator::text
        FROM public.fx_rate_versions
        WHERE cancelled_at IS NULL
          AND effective_from <= now()
          AND (effective_to IS NULL OR effective_to > now())
        ORDER BY effective_from DESC, id ASC
      `,
      db<{ code: string; decimals: number }[]>`
        SELECT code, decimals FROM public.currencies
      `,
    ]);
    fxRows = fx;
    const mutable: Record<string, number> = { ...DEFAULT_CURRENCY_DECIMALS };
    for (const c of curs) mutable[c.code] = Number(c.decimals);
    decimalsMap = mutable;
  }

  const now = new Date();
  const utcYear = now.getUTCFullYear();
  const utcMonth = now.getUTCMonth();
  const utcDay = now.getUTCDate();
  const todayUtc = now.toISOString().slice(0, 10);
  const monthStartUtc = `${todayUtc.slice(0, 7)}-01`;
  const dayStartIso = new Date(Date.UTC(utcYear, utcMonth, utcDay)).toISOString();
  const nextDayIso = new Date(Date.UTC(utcYear, utcMonth, utcDay + 1)).toISOString();
  const monthStartIso = new Date(Date.UTC(utcYear, utcMonth, 1)).toISOString();
  const nextMonthIso = new Date(Date.UTC(utcYear, utcMonth + 1, 1)).toISOString();
  const disabledChannelIds: string[] = [];

  for (const channel of channels) {
    const budget = BigInt(channel.soft_budget_usd_atoms);
    const budgetCurrency = channel.soft_budget_currency ?? "USD";
    const isDaily = channel.soft_budget_window === "DAILY";
    const startDay = isDaily ? todayUtc : monthStartUtc;
    const windowStartIso = isDaily ? dayStartIso : monthStartIso;
    const windowEndIso = isDaily ? nextDayIso : nextMonthIso;

    let spent = 0n;
    let fxMissing = false;
    if (budgetCurrency === "USD") {
      const [sumRow] = await db<SpendSumRow[]>`
        SELECT coalesce(sum(supplier_cost_usd_atoms), 0)::text AS spent_usd_atoms
        FROM public.usage_daily_rollups
        WHERE channel_id = ${channel.id}::uuid
          AND day >= ${startDay}::date
          AND day <= ${todayUtc}::date
      `;
      spent = BigInt(sumRow?.spent_usd_atoms ?? "0");
    } else {
      const grouped = await db<CurrencySpendGroupRow[]>`
        SELECT
          supplier_currency,
          coalesce(sum(supplier_cost_atoms), 0)::text AS supplier_cost_atoms,
          coalesce(sum(supplier_cost_usd_atoms), 0)::text AS supplier_cost_usd_atoms
        FROM public.usage_charges
        WHERE channel_id = ${channel.id}::uuid
          AND created_at >= ${windowStartIso}::timestamptz
          AND created_at < ${windowEndIso}::timestamptz
        GROUP BY supplier_currency
      `;
      if (grouped.length > 0) {
        for (const g of grouped) {
          if (g.supplier_currency === budgetCurrency) {
            spent += BigInt(g.supplier_cost_atoms);
          } else {
            const usdAtoms = BigInt(g.supplier_cost_usd_atoms);
            const rawAtoms = BigInt(g.supplier_cost_atoms);
            const converted =
              usdAtoms > 0n
                ? convertAtomsByActiveFx({
                    atoms: usdAtoms,
                    fromCurrency: "USD",
                    toCurrency: budgetCurrency,
                    fxRows,
                    decimalsMap,
                    rounding: "ceil",
                  })
                : convertAtomsByActiveFx({
                    atoms: rawAtoms,
                    fromCurrency: g.supplier_currency,
                    toCurrency: budgetCurrency,
                    fxRows,
                    decimalsMap,
                    rounding: "ceil",
                  });
            if (converted === null) {
              fxMissing = true;
              break;
            }
            spent += converted;
          }
        }
      } else {
        const [sumRow] = await db<SpendSumRow[]>`
          SELECT coalesce(sum(supplier_cost_usd_atoms), 0)::text AS spent_usd_atoms
          FROM public.usage_daily_rollups
          WHERE channel_id = ${channel.id}::uuid
            AND day >= ${startDay}::date
            AND day <= ${todayUtc}::date
        `;
        const converted = convertAtomsByActiveFx({
          atoms: BigInt(sumRow?.spent_usd_atoms ?? "0"),
          fromCurrency: "USD",
          toCurrency: budgetCurrency,
          fxRows,
          decimalsMap,
          rounding: "ceil",
        });
        if (converted === null) {
          fxMissing = true;
        } else {
          spent = converted;
        }
      }
    }

    if (fxMissing) {
      console.warn(
        JSON.stringify({
          service: "worker",
          event: "soft_budget_fx_missing",
          channel_id: channel.id,
          channel_name: channel.name,
          budget_currency: budgetCurrency,
          window: channel.soft_budget_window,
        }),
      );
      continue;
    }

    if (spent < budget) continue;

    const reason = `soft_budget_exceeded:${channel.soft_budget_window}:${budgetCurrency}:${spent.toString()}/${budget.toString()}`;
    const updated = await db<{ id: string }[]>`
      UPDATE public.channels
      SET enabled = false, auto_disabled_reason = ${reason}
      WHERE id = ${channel.id}::uuid AND enabled = true
      RETURNING id
    `;
    if (updated.length === 0) continue;

    disabledChannelIds.push(channel.id);
    await insertChannelHealthEvent(db, {
      channelId: channel.id,
      eventType: "SOFT_BUDGET_DISABLED",
      detail: {
        channel_name: channel.name,
        window: channel.soft_budget_window,
        currency: budgetCurrency,
        spent_atoms: spent.toString(),
        soft_budget_atoms: budget.toString(),
      },
    });
    const auditId = fastUuidV7();
    await db`
      INSERT INTO public.admin_audit_logs (id, actor_user_id, action, target_type, target_id, payload)
      VALUES (
        ${auditId}::uuid,
        NULL,
        'channel.soft_budget_disabled',
        'channel',
        ${channel.id},
        ${asJsonParam(db, {
          channel_name: channel.name,
          window: channel.soft_budget_window,
          currency: budgetCurrency,
          spent_usd_atoms: spent.toString(),
          soft_budget_usd_atoms: budget.toString(),
        })}
      )
    `;

    if (options.alertWebhookUrl) {
      await sendSoftBudgetAlert(
        options.alertWebhookUrl,
        {
          event: "channel.soft_budget_disabled",
          channel_id: channel.id,
          channel_name: channel.name,
          window: channel.soft_budget_window,
          currency: budgetCurrency,
          spent_usd_atoms: spent.toString(),
          soft_budget_usd_atoms: budget.toString(),
          occurred_at: now.toISOString(),
        },
        {
          allowPrivate: options.allowPrivateWebhooks ?? false,
          privateCidrs: options.privateWebhookCidrs ?? [],
          signingSecret: options.alertSigningSecret,
          fetchImpl: options.fetchImpl,
        },
      );
    }
  }

  if (disabledChannelIds.length > 0) {
    await options.invalidateConfig?.("channel_soft_budget_disabled");
  }

  return {
    channelsBudgetChecked: channels.length,
    channelsAutoDisabled: disabledChannelIds.length,
    disabledChannelIds,
  };
}

export async function runChannelHealthJob(
  db: SQL,
  options: ChannelHealthJobOptions,
): Promise<ChannelHealthJobSummary> {
  const [probe, budget, expiredOverridesCleaned, prunedHealthEvents, balancesRefreshed] =
    await Promise.all([
      probeCooledDownKeys(db, options),
      checkChannelSoftBudgets(db, options),
      cleanupExpiredRuntimeOverrides(db, options),
      pruneOldChannelHealthEvents(db, options.healthEventRetentionDays),
      refreshChannelBalances(db, options),
    ]);
  return {
    keysProbed: probe.keysProbed,
    keysRecovered: probe.keysRecovered,
    channelsBudgetChecked: budget.channelsBudgetChecked,
    channelsAutoDisabled: budget.channelsAutoDisabled,
    disabledChannelIds: budget.disabledChannelIds,
    expiredOverridesCleaned,
    prunedHealthEvents,
    balancesRefreshed,
  };
}
