import type { QuotaGuard } from "@gateway/billing";
import type { ChannelForcedStatus } from "@gateway/db";
import type { EncryptionKeyring } from "@gateway/runtime";
import type { SQL } from "bun";
import { checkChannelSoftBudgets } from "./channel-budget-job.ts";
import {
  insertChannelHealthEvent,
  probeCooledDownKeys,
  refreshChannelBalances,
} from "./channel-probe-job.ts";

export { checkChannelSoftBudgets, probeCooledDownKeys, refreshChannelBalances };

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

type ExpiredOverrideRow = {
  channel_id: string;
  forced_status: ChannelForcedStatus;
  reason: string | null;
};

const DEFAULT_HEALTH_EVENT_RETENTION_DAYS = 30;
const DEFAULT_HEALTH_EVENT_PRUNE_BATCH = 5_000;
const DEFAULT_HEALTH_EVENT_PRUNE_MAX_BATCHES = 10;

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
