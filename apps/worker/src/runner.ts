import type { QuotaGuard } from "@gateway/billing";
import {
  checkDbReadiness,
  getPartitionRunwayMonths,
  releaseAdvisorySessionLock,
  tryAdvisorySessionLock,
} from "@gateway/db";
import type { PricingSyncSource } from "@gateway/providers";
import { createTransport, VertexTokens, type EncryptionKeyring } from "@gateway/runtime";
import { RedisClient, type SQL } from "bun";
import { runAlertsAndMailJob, type MailSender } from "./alerts-and-mail-job.ts";
import { runAsyncTasksJob } from "./async-tasks-job.ts";
import { runBillingMaintenance } from "./billing-maintenance-job.ts";
import { runChannelHealthJob, type ConfigInvalidator } from "./channel-health-job.ts";
import { runOrphanHoldsSweep } from "./orphan-holds-job.ts";
import { runPricingSyncJob } from "./pricing-sync-job.ts";
import { runRollupsRefresh } from "./rollups-job.ts";
import { runUsageMonitorJob } from "./usage-monitor-job.ts";

export type WorkerRunnerOptions = {
  readonly db: SQL;
  readonly quotaGuard?: QuotaGuard | null | undefined;
  readonly redisUrl?: string | undefined;
  readonly redisKeyPrefix?: string | undefined;
  readonly keyring?: EncryptionKeyring | null | undefined;
  readonly leaderLockKey?: number | undefined;
  readonly orphanSweepIntervalMs?: number | undefined;
  readonly reconcileIntervalMs?: number | undefined;
  readonly rollupIntervalMs?: number | undefined;
  readonly billingMaintenanceIntervalMs?: number | undefined;
  readonly channelHealthIntervalMs?: number | undefined;
  readonly asyncTasksIntervalMs?: number | undefined;
  readonly alertsIntervalMs?: number | undefined;
  readonly usageMonitorIntervalMs?: number | undefined;
  readonly requestLogRetentionDays?: number | undefined;
  readonly pricingSyncIntervalMs?: number | undefined;
  readonly pricingSyncSource?: PricingSyncSource | undefined;
  readonly pricingSyncUrl?: string | undefined;
  readonly pricingSyncMarkupBps?: number | undefined;
  readonly partitionRunwayTargetMonths?: number | undefined;
  readonly alertWebhookUrl?: string | undefined;
  readonly alertSigningSecret?: string | undefined;
  readonly allowPrivateWebhooks?: boolean | undefined;
  readonly mailSender?: MailSender | undefined;
  readonly allowPrivateUpstream?: boolean | undefined;
  readonly privateUpstreamCidrs?: readonly string[] | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
};

export type WorkerTickResult = {
  readonly isLeader: boolean;
  readonly holdsSwept: number;
  readonly rollupRowsProcessed: number;
  readonly expiredGrants: number;
  readonly expiredSubscriptions: number;
  readonly resetSubscriptions: number;
  readonly partitionRunwayMonths: number;
  readonly keysRecovered: number;
  readonly channelsAutoDisabled: number;
  readonly pricingModelsUpdated: number;
  readonly asyncTasksPolled: number;
  readonly asyncTasksRefunded: number;
  readonly alertsDelivered: number;
  readonly mailJobsSent: number;
  readonly usageMonitorFindings: number;
};

export type WorkerRunner = {
  isLeader(): boolean;
  status(): {
    leader: boolean;
    partition_runway_months: number;
    last_rollup_at: string | null;
    last_sweep_at: string | null;
    last_maintenance_at: string | null;
  };
  metrics(): string;
  runOnce(options?: {
    readonly includePricingSync?: boolean | undefined;
  }): Promise<WorkerTickResult>;
  start(): Promise<void>;
  stop(): Promise<void>;
};

export function createWorkerRunner(options: WorkerRunnerOptions): WorkerRunner {
  const { db } = options;
  const quotaGuard = options.quotaGuard ?? null;
  const redisKeyPrefix = options.redisKeyPrefix ?? "stg";
  const leaderLockKey = options.leaderLockKey ?? 88421001;
  const targetRunway = options.partitionRunwayTargetMonths ?? 3;

  let reservedConn: Awaited<ReturnType<SQL["reserve"]>> | null = null;
  let hasLeadership = false;
  let running = false;
  let stopped = false;
  let leadershipCheck: Promise<boolean> | null = null;
  let pubClient: RedisClient | null = null;
  let asyncTransport: ReturnType<typeof createTransport> | null = null;
  const vertexTokens = new VertexTokens();

  function getAsyncTransport(): ReturnType<typeof createTransport> {
    asyncTransport ??= createTransport(16);
    return asyncTransport;
  }

  const timers: ReturnType<typeof setInterval>[] = [];
  const lanes = {
    rollups: Promise.resolve(),
    holds: Promise.resolve(),
    maintenance: Promise.resolve(),
    health: Promise.resolve(),
    asyncTasks: Promise.resolve(),
    alerts: Promise.resolve(),
    usageMonitor: Promise.resolve(),
    pricing: Promise.resolve(),
  };

  let partitionRunwayMonths = 0;
  let orphanHoldsSweptTotal = 0;
  let rollupRowsProcessedTotal = 0;
  let expiredGrantsTotal = 0;
  let softBudgetDisablesTotal = 0;
  let recoveredKeysTotal = 0;
  let pricingSyncUpdatesTotal = 0;
  let asyncTasksPolledTotal = 0;
  let asyncTasksRefundedTotal = 0;
  let alertsDeliveredTotal = 0;
  let mailJobsSentTotal = 0;
  let usageMonitorFindingsTotal = 0;
  let lastRollupAt: string | null = null;
  let lastSweepAt: string | null = null;
  let lastMaintenanceAt: string | null = null;

  const invalidateConfig: ConfigInvalidator = async (reason) => {
    if (quotaGuard) {
      await quotaGuard.publishConfigEpoch().catch(() => 0);
      return;
    }
    if (!options.redisUrl) return;
    try {
      if (!pubClient) {
        pubClient = new RedisClient(options.redisUrl, {
          connectionTimeout: 2000,
          autoReconnect: true,
          maxRetries: 2,
        });
      }
      if (!pubClient.connected) {
        await pubClient.connect();
      }
      const epochRaw = await pubClient.send("INCR", [`${redisKeyPrefix}:config:epoch`]);
      const epoch = Number(epochRaw) || 0;
      await pubClient.send("PUBLISH", [
        `${redisKeyPrefix}:config:invalidate`,
        JSON.stringify({ epoch, reason, at: Date.now() }),
      ]);
    } catch {
      void 0;
    }
  };

  async function checkLeadership(): Promise<boolean> {
    if (stopped) return false;
    if (hasLeadership && reservedConn) {
      try {
        const [lock] = await reservedConn<{ held: boolean }[]>`
          SELECT NOT pg_is_in_recovery() AND EXISTS (
            SELECT 1
            FROM pg_locks
            WHERE locktype = 'advisory'
              AND pid = pg_backend_pid()
              AND objsubid = 1
              AND ((classid::bigint << 32) | objid::bigint) = ${leaderLockKey}
              AND mode = 'ExclusiveLock'
              AND granted
          ) AS held
        `;
        if (lock?.held) return true;
      } catch {
        void 0;
      }
      hasLeadership = false;
      try {
        reservedConn.release();
      } catch {
        void 0;
      }
      reservedConn = null;
    }

    try {
      if (!reservedConn) {
        reservedConn = await db.reserve();
      }
      const [writableRow] = await reservedConn<{ writable: boolean }[]>`
        SELECT NOT pg_is_in_recovery() AND current_setting('transaction_read_only') = 'off' AS writable
      `;
      if (!writableRow?.writable) {
        reservedConn.release();
        reservedConn = null;
        return false;
      }
      const locked = await tryAdvisorySessionLock(reservedConn, leaderLockKey);
      hasLeadership = locked;
      if (!locked) {
        reservedConn.release();
        reservedConn = null;
      }
      return hasLeadership;
    } catch {
      hasLeadership = false;
      if (reservedConn) {
        try {
          reservedConn.release();
        } catch {
          void 0;
        }
        reservedConn = null;
      }
      return false;
    }
  }

  function ensureLeadership(): Promise<boolean> {
    leadershipCheck ??= checkLeadership().finally(() => {
      leadershipCheck = null;
    });
    return leadershipCheck;
  }

  async function releaseLeadership(): Promise<void> {
    const wasLeader = hasLeadership;
    hasLeadership = false;
    if (!reservedConn) return;
    const conn = reservedConn;
    reservedConn = null;
    try {
      if (wasLeader) {
        await releaseAdvisorySessionLock(conn, leaderLockKey);
      }
    } catch {
      void 0;
    } finally {
      try {
        conn.release();
      } catch {
        void 0;
      }
    }
  }

  function healthJobOptions() {
    return {
      keyring: options.keyring ?? null,
      quotaGuard,
      invalidateConfig,
      alertWebhookUrl: options.alertWebhookUrl,
      alertSigningSecret: options.alertSigningSecret,
      allowPrivateWebhooks: options.allowPrivateWebhooks,
      allowPrivateUpstream: options.allowPrivateUpstream,
      privateUpstreamCidrs: options.privateUpstreamCidrs,
      fetchImpl: options.fetchImpl,
    };
  }

  function scheduleLane(
    lane: keyof typeof lanes,
    intervalMs: number,
    task: () => Promise<void>,
  ): void {
    let pending = false;
    const timer = setInterval(() => {
      if (stopped || pending) return;
      pending = true;
      lanes[lane] = lanes[lane]
        .then(async () => {
          if (stopped) return;
          if (!(await ensureLeadership())) return;
          await task();
        })
        .catch((error: unknown) => {
          console.error(
            JSON.stringify({
              service: "worker",
              lane,
              level: "error",
              error: error instanceof Error ? error.message : String(error),
            }),
          );
        })
        .finally(() => {
          pending = false;
        });
    }, intervalMs);
    timer.unref();
    timers.push(timer);
  }

  async function runOnce(runOpts?: {
    readonly includePricingSync?: boolean | undefined;
  }): Promise<WorkerTickResult> {
    const leader = await ensureLeadership();
    if (!leader) {
      partitionRunwayMonths = await getPartitionRunwayMonths(db).catch(() => partitionRunwayMonths);
      return {
        isLeader: false,
        holdsSwept: 0,
        rollupRowsProcessed: 0,
        expiredGrants: 0,
        expiredSubscriptions: 0,
        resetSubscriptions: 0,
        partitionRunwayMonths,
        keysRecovered: 0,
        channelsAutoDisabled: 0,
        pricingModelsUpdated: 0,
        asyncTasksPolled: 0,
        asyncTasksRefunded: 0,
        alertsDelivered: 0,
        mailJobsSent: 0,
        usageMonitorFindings: 0,
      };
    }

    const rollups = await runRollupsRefresh(db);
    rollupRowsProcessedTotal += rollups.processedRows;
    lastRollupAt = new Date().toISOString();

    const holds = await runOrphanHoldsSweep(db, quotaGuard, { forceReconcile: true });
    orphanHoldsSweptTotal += holds.holdsSwept;
    lastSweepAt = new Date().toISOString();

    const maintenance = await runBillingMaintenance(db, quotaGuard, {
      partitionRunwayMonths: targetRunway,
      requestLogRetentionDays: options.requestLogRetentionDays,
    });
    expiredGrantsTotal += maintenance.expiredGrantCount;
    partitionRunwayMonths = maintenance.partitionRunwayMonths;
    lastMaintenanceAt = new Date().toISOString();

    const health = await runChannelHealthJob(db, healthJobOptions());
    recoveredKeysTotal += health.keysRecovered;
    softBudgetDisablesTotal += health.channelsAutoDisabled;

    const asyncTasks = await runAsyncTasksJob(db, {
      quotaGuard,
      keyring: options.keyring ?? null,
      transport: getAsyncTransport(),
      vertexTokens,
      allowPrivateUpstream: options.allowPrivateUpstream,
      privateUpstreamCidrs: options.privateUpstreamCidrs,
    });
    asyncTasksPolledTotal += asyncTasks.tasksPolled;
    asyncTasksRefundedTotal += asyncTasks.tasksRefunded;

    const alerts = await runAlertsAndMailJob(db, {
      keyring: options.keyring ?? null,
      allowPrivateWebhooks: options.allowPrivateWebhooks,
      privateWebhookCidrs: [],
      webhookSigningSecret: options.alertSigningSecret,
      fetchImpl: options.fetchImpl,
      mailSender: options.mailSender,
    });
    alertsDeliveredTotal += alerts.webhooksDelivered;
    mailJobsSentTotal += alerts.mailJobsSent;

    const monitor = await runUsageMonitorJob(db);
    usageMonitorFindingsTotal += monitor.findingsCreated;

    let pricingModelsUpdated = 0;
    if (runOpts?.includePricingSync && options.pricingSyncSource) {
      const sync = await runPricingSyncJob(db, {
        source: options.pricingSyncSource,
        catalogUrl: options.pricingSyncUrl,
        markupBps: options.pricingSyncMarkupBps,
        allowPrivateUpstream: options.allowPrivateUpstream,
        privateUpstreamCidrs: options.privateUpstreamCidrs,
        invalidateConfig,
      });
      pricingModelsUpdated = sync.updatedModels;
      pricingSyncUpdatesTotal += sync.updatedModels;
    }

    return {
      isLeader: true,
      holdsSwept: holds.holdsSwept,
      rollupRowsProcessed: rollups.processedRows,
      expiredGrants: maintenance.expiredGrantCount,
      expiredSubscriptions: maintenance.expiredSubscriptions,
      resetSubscriptions: maintenance.resetSubscriptions,
      partitionRunwayMonths,
      keysRecovered: health.keysRecovered,
      channelsAutoDisabled: health.channelsAutoDisabled,
      pricingModelsUpdated,
      asyncTasksPolled: asyncTasks.tasksPolled,
      asyncTasksRefunded: asyncTasks.tasksRefunded,
      alertsDelivered: alerts.webhooksDelivered,
      mailJobsSent: alerts.mailJobsSent,
      usageMonitorFindings: monitor.findingsCreated,
    };
  }

  return {
    isLeader: () => hasLeadership,

    status: () => ({
      leader: hasLeadership,
      partition_runway_months: partitionRunwayMonths,
      last_rollup_at: lastRollupAt,
      last_sweep_at: lastSweepAt,
      last_maintenance_at: lastMaintenanceAt,
    }),

    metrics: () =>
      [
        `stg_worker_is_leader ${hasLeadership ? 1 : 0}`,
        `stg_worker_partition_runway_months ${partitionRunwayMonths}`,
        `stg_worker_orphan_holds_swept_total ${orphanHoldsSweptTotal}`,
        `stg_worker_rollup_rows_processed_total ${rollupRowsProcessedTotal}`,
        `stg_worker_expired_grants_total ${expiredGrantsTotal}`,
        `stg_worker_soft_budget_disables_total ${softBudgetDisablesTotal}`,
        `stg_worker_recovered_keys_total ${recoveredKeysTotal}`,
        `stg_worker_pricing_sync_updates_total ${pricingSyncUpdatesTotal}`,
        `stg_worker_async_tasks_polled_total ${asyncTasksPolledTotal}`,
        `stg_worker_async_tasks_refunded_total ${asyncTasksRefundedTotal}`,
        `stg_worker_alerts_delivered_total ${alertsDeliveredTotal}`,
        `stg_worker_mail_jobs_sent_total ${mailJobsSentTotal}`,
        `stg_worker_usage_monitor_findings_total ${usageMonitorFindingsTotal}`,
      ].join("\n") + "\n",

    runOnce,

    async start() {
      if (running) return;
      running = true;
      stopped = false;
      const leader = await ensureLeadership();
      if (leader) {
        const initWork = lanes.maintenance
          .then(async () => {
            if (stopped) return;
            const maintenance = await runBillingMaintenance(db, quotaGuard, {
              partitionRunwayMonths: targetRunway,
              requestLogRetentionDays: options.requestLogRetentionDays,
            }).catch(() => null);
            if (maintenance) {
              expiredGrantsTotal += maintenance.expiredGrantCount;
              partitionRunwayMonths = maintenance.partitionRunwayMonths;
              lastMaintenanceAt = new Date().toISOString();
            }
          })
          .catch(() => undefined);
        lanes.maintenance = initWork;
        await initWork;
      } else {
        partitionRunwayMonths = await getPartitionRunwayMonths(db).catch(() => 0);
      }
      if (stopped) return;

      scheduleLane("rollups", options.rollupIntervalMs ?? 1_000, async () => {
        const res = await runRollupsRefresh(db);
        rollupRowsProcessedTotal += res.processedRows;
        lastRollupAt = new Date().toISOString();
      });

      let lastReconcileAtMs = 0;
      const reconcileIntervalMs = options.reconcileIntervalMs ?? 60_000;
      scheduleLane("holds", options.orphanSweepIntervalMs ?? 30_000, async () => {
        const nowMs = Date.now();
        const shouldReconcile = nowMs - lastReconcileAtMs >= reconcileIntervalMs;
        const res = await runOrphanHoldsSweep(db, quotaGuard, { forceReconcile: shouldReconcile });
        orphanHoldsSweptTotal += res.holdsSwept;
        if (shouldReconcile || res.holdsSwept > 0) lastReconcileAtMs = nowMs;
        lastSweepAt = new Date().toISOString();
      });

      scheduleLane("maintenance", options.billingMaintenanceIntervalMs ?? 60_000, async () => {
        const res = await runBillingMaintenance(db, quotaGuard, {
          partitionRunwayMonths: targetRunway,
          requestLogRetentionDays: options.requestLogRetentionDays,
        });
        expiredGrantsTotal += res.expiredGrantCount;
        partitionRunwayMonths = res.partitionRunwayMonths;
        lastMaintenanceAt = new Date().toISOString();
      });

      scheduleLane("health", options.channelHealthIntervalMs ?? 30_000, async () => {
        const res = await runChannelHealthJob(db, healthJobOptions());
        recoveredKeysTotal += res.keysRecovered;
        softBudgetDisablesTotal += res.channelsAutoDisabled;
      });

      scheduleLane("asyncTasks", options.asyncTasksIntervalMs ?? 10_000, async () => {
        const res = await runAsyncTasksJob(db, {
          quotaGuard,
          keyring: options.keyring ?? null,
          transport: getAsyncTransport(),
          vertexTokens,
          allowPrivateUpstream: options.allowPrivateUpstream,
          privateUpstreamCidrs: options.privateUpstreamCidrs,
        });
        asyncTasksPolledTotal += res.tasksPolled;
        asyncTasksRefundedTotal += res.tasksRefunded;
      });

      scheduleLane("alerts", options.alertsIntervalMs ?? 30_000, async () => {
        const res = await runAlertsAndMailJob(db, {
          keyring: options.keyring ?? null,
          allowPrivateWebhooks: options.allowPrivateWebhooks,
          privateWebhookCidrs: [],
          webhookSigningSecret: options.alertSigningSecret,
          fetchImpl: options.fetchImpl,
          mailSender: options.mailSender,
        });
        alertsDeliveredTotal += res.webhooksDelivered;
        mailJobsSentTotal += res.mailJobsSent;
      });

      scheduleLane("usageMonitor", options.usageMonitorIntervalMs ?? 60_000, async () => {
        const res = await runUsageMonitorJob(db);
        usageMonitorFindingsTotal += res.findingsCreated;
      });

      if ((options.pricingSyncIntervalMs ?? 0) > 0 && options.pricingSyncSource) {
        const source = options.pricingSyncSource;
        scheduleLane("pricing", options.pricingSyncIntervalMs!, async () => {
          const res = await runPricingSyncJob(db, {
            source,
            catalogUrl: options.pricingSyncUrl,
            markupBps: options.pricingSyncMarkupBps,
            allowPrivateUpstream: options.allowPrivateUpstream,
            privateUpstreamCidrs: options.privateUpstreamCidrs,
            invalidateConfig,
          });
          pricingSyncUpdatesTotal += res.updatedModels;
        });
      }
    },

    async stop() {
      stopped = true;
      running = false;
      for (const timer of timers) clearInterval(timer);
      timers.length = 0;
      await Promise.all(Object.values(lanes));
      await leadershipCheck;
      await releaseLeadership();
      if (pubClient) {
        pubClient.close();
        pubClient = null;
      }
      if (asyncTransport) {
        asyncTransport.close();
        asyncTransport = null;
      }
    },
  };
}

export function createWorkerHttpHandler(input: {
  readonly db: SQL;
  readonly quotaGuard?: QuotaGuard | null | undefined;
  readonly runner: WorkerRunner;
}): (req: Request) => Promise<Response> {
  const { db, quotaGuard, runner } = input;
  return async (req: Request) => {
    const path = new URL(req.url).pathname;
    if (path === "/livez") {
      return Response.json({ status: "ok" });
    }
    if (path === "/metrics") {
      return new Response(runner.metrics(), {
        status: 200,
        headers: { "content-type": "text/plain; version=0.0.4; charset=utf-8" },
      });
    }
    if (path === "/readyz") {
      const [dbReady, runwayMonths, redisOk] = await Promise.all([
        checkDbReadiness(db),
        getPartitionRunwayMonths(db).catch(() => 0),
        quotaGuard ? quotaGuard.ping().catch(() => false) : Promise.resolve(true),
      ]);
      const ready = dbReady.ok && runwayMonths >= 1 && redisOk;
      return Response.json(
        {
          status: ready ? "ready" : "not_ready",
          ...runner.status(),
          partition_runway_months: runwayMonths,
          db: dbReady,
          redis_ok: redisOk,
        },
        { status: ready ? 200 : 503 },
      );
    }
    return new Response("Not Found", { status: 404 });
  };
}
