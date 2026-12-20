import type { SQL } from "bun";
import {
  createAsyncTasksRepository,
  createChannelHealthStore,
  createGatewayConfigNodeRepository,
  createLedgerEngine,
  createSupplierAccountingRepository,
  createSupplierReceiptInbox,
  prepareLedgerMonth,
  pruneLedgerHotTables,
  type PruneLedgerHotTablesResult,
} from "@gateway/ledger";
import { createReconciliationPoller } from "./reconciliation-poll.ts";

type WorkerTickStats = {
  is_leader: boolean;
  swept_holds: number;
  swept_leases: number;
  expired_wallets: number;
  collected_debts: number;
  rebalanced_accounts: number;
  delivered_outbox_events: number;
  prepared_months: string[];
};

export type LedgerPruneOptions = {
  enabled?: boolean;
  settledHoldRetentionHours?: number;
  outboxRetentionHours?: number;
  requestLogRetentionDays?: number;
  batchLimit?: number;
};

type ResolvedLedgerPruneConfig = {
  enabled: boolean;
  settledHoldRetentionHours: number;
  outboxRetentionHours: number;
  requestLogRetentionDays: number;
  batchLimit: number;
};

function parsePositiveIntOption(value: unknown, name: string, min: number, max: number): number {
  const num =
    typeof value === "string" ? (/^\d+$/.test(value) ? Number(value) : NaN) : Number(value);
  if (!Number.isSafeInteger(num) || num < min || num > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}`);
  }
  return num;
}

export function loadLedgerPruneOptionsFromEnv(
  env: Record<string, string | undefined> = process.env,
): LedgerPruneOptions | undefined {
  const rawEnabled = env.LEDGER_PRUNE_ENABLED;
  if (rawEnabled !== undefined && rawEnabled !== "true" && rawEnabled !== "false") {
    throw new Error("LEDGER_PRUNE_ENABLED must be true or false");
  }
  const hasRetention =
    env.LEDGER_SETTLED_HOLD_RETENTION_HOURS !== undefined ||
    env.LEDGER_OUTBOX_RETENTION_HOURS !== undefined ||
    env.LEDGER_REQUEST_LOG_RETENTION_DAYS !== undefined ||
    env.LEDGER_PRUNE_BATCH_LIMIT !== undefined;
  if (rawEnabled === undefined && !hasRetention) return undefined;
  return {
    enabled: rawEnabled !== undefined ? rawEnabled === "true" : hasRetention,
    ...(env.LEDGER_SETTLED_HOLD_RETENTION_HOURS !== undefined
      ? {
          settledHoldRetentionHours: parsePositiveIntOption(
            env.LEDGER_SETTLED_HOLD_RETENTION_HOURS,
            "LEDGER_SETTLED_HOLD_RETENTION_HOURS",
            1,
            87_600,
          ),
        }
      : {}),
    ...(env.LEDGER_OUTBOX_RETENTION_HOURS !== undefined
      ? {
          outboxRetentionHours: parsePositiveIntOption(
            env.LEDGER_OUTBOX_RETENTION_HOURS,
            "LEDGER_OUTBOX_RETENTION_HOURS",
            1,
            87_600,
          ),
        }
      : {}),
    ...(env.LEDGER_REQUEST_LOG_RETENTION_DAYS !== undefined
      ? {
          requestLogRetentionDays: parsePositiveIntOption(
            env.LEDGER_REQUEST_LOG_RETENTION_DAYS,
            "LEDGER_REQUEST_LOG_RETENTION_DAYS",
            1,
            3_650,
          ),
        }
      : {}),
    ...(env.LEDGER_PRUNE_BATCH_LIMIT !== undefined
      ? {
          batchLimit: parsePositiveIntOption(
            env.LEDGER_PRUNE_BATCH_LIMIT,
            "LEDGER_PRUNE_BATCH_LIMIT",
            1,
            50_000,
          ),
        }
      : {}),
  };
}

function resolveLedgerPruneConfig(
  explicit: LedgerPruneOptions | undefined,
): ResolvedLedgerPruneConfig {
  const src = explicit ?? loadLedgerPruneOptionsFromEnv(process.env);
  const settledHoldRetentionHours =
    src?.settledHoldRetentionHours !== undefined
      ? parsePositiveIntOption(
          src.settledHoldRetentionHours,
          "settledHoldRetentionHours",
          1,
          87_600,
        )
      : 72;
  const outboxRetentionHours =
    src?.outboxRetentionHours !== undefined
      ? parsePositiveIntOption(src.outboxRetentionHours, "outboxRetentionHours", 1, 87_600)
      : 72;
  const requestLogRetentionDays =
    src?.requestLogRetentionDays !== undefined
      ? parsePositiveIntOption(src.requestLogRetentionDays, "requestLogRetentionDays", 1, 3_650)
      : 30;
  const batchLimit =
    src?.batchLimit !== undefined
      ? parsePositiveIntOption(src.batchLimit, "batchLimit", 1, 50_000)
      : 5000;
  const enabled =
    src?.enabled !== undefined
      ? src.enabled
      : src !== undefined &&
        (src.settledHoldRetentionHours !== undefined ||
          src.outboxRetentionHours !== undefined ||
          src.requestLogRetentionDays !== undefined ||
          src.batchLimit !== undefined);
  return {
    enabled,
    settledHoldRetentionHours,
    outboxRetentionHours,
    requestLogRetentionDays,
    batchLimit,
  };
}

type WorkerRunnerOptions = {
  db: SQL;
  sweepIntervalMs?: number;
  maintenanceIntervalMs?: number;
  outboxIntervalMs?: number;
  partitionIntervalMs?: number;
  monitorIntervalMs?: number;
  businessWebhookUrl?: string;
  businessWebhookToken?: string;
  outboxConsumerName?: string;
  leaseKey?: number;
  fetchImpl?: typeof fetch;
  supplierPoll?: {
    env: Record<string, string | undefined>;
    transport: Parameters<typeof import("@gateway/runtime").fetchSupplierAccountingBody>[0];
  };
  healthDb?: SQL;
  probeChannels?: (signal: AbortSignal) => Promise<number>;
  probeIntervalMs?: number;
  channelHealthRetentionDays?: number;
  ledgerPrune?: LedgerPruneOptions;
};

function currentAndNextMonths(now = new Date()): [string, string] {
  const fmt = (d: Date) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
  const current = fmt(now);
  const nextDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  return [current, fmt(nextDate)];
}

export function createWorkerRunner(options: WorkerRunnerOptions) {
  const db = options.db;
  const ledger = createLedgerEngine(db, { enableLeases: false });
  const asyncTasks = createAsyncTasksRepository(db);
  const configNodes = createGatewayConfigNodeRepository(db);
  const channelHealth = createChannelHealthStore(options.healthDb ?? db);
  const healthRetentionDays = options.channelHealthRetentionDays ?? 30;
  const ledgerPruneConfig = resolveLedgerPruneConfig(options.ledgerPrune);
  const leaseKey = options.leaseKey ?? 81442599;
  const consumerName = options.outboxConsumerName ?? "business_webhook";
  const fetchImpl = options.fetchImpl ?? fetch;
  const reconciliationInterval = Number(process.env.WORKER_RECONCILIATION_MS ?? 5000);
  const reconciliationBatch = Number(process.env.WORKER_RECONCILIATION_BATCH ?? 16);
  if (
    ![reconciliationInterval, reconciliationBatch].every(
      (value) => Number.isSafeInteger(value) && value > 0,
    )
  )
    throw new Error("Worker reconciliation interval and batch must be positive integers");

  let reservedConn: Awaited<ReturnType<SQL["reserve"]>> | null = null;
  let hasLeadership = false;
  let leadershipProbe: AbortController | undefined;
  let activeProbe: Promise<void> | undefined;
  let running = false;
  let stopped = false;
  const timers: ReturnType<typeof setInterval>[] = [];
  const lanes = {
    ledger: Promise.resolve(),
    outbox: Promise.resolve(),
    monitoring: Promise.resolve(),
    reconciliation: Promise.resolve(),
    supplierPolling: Promise.resolve(),
    probing: Promise.resolve(),
  };
  let leadershipCheck: Promise<boolean> | null = null;
  let lastSuccessfulSweep: string | null = null;
  let lastSuccessfulDelivery: string | null = null;
  let lastOperationsSample = 0;
  let operationsSample: Record<string, number> = {};
  let deliveryFailures = 0;
  let sweptHoldsTotal = 0;
  let sweptLeasesTotal = 0;
  let reconciledReceiptsTotal = 0;
  let reconciledWaiversTotal = 0;
  let reconciliationLookupsTotal = 0;
  let reconciliationImportsTotal = 0;
  let probedChannelsTotal = 0;
  let prunedHealthRowsTotal = 0;
  let prunedHoldsTotal = 0;
  let prunedOutboxTotal = 0;
  let prunedRequestLogsTotal = 0;
  let reconciliationStop = new AbortController();
  const supplierInbox = createSupplierReceiptInbox(db, ledger);
  const accounting = createSupplierAccountingRepository(db);
  let receiptPoller = createReconciliationPoller(
    ledger,
    accounting,
    supplierInbox,
    options.supplierPoll?.env,
    options.supplierPoll?.transport,
  );

  async function pollEvidence() {
    const { requested, imported } = await receiptPoller
      .run(reconciliationBatch, reconciliationStop.signal)
      .catch((error: unknown) => {
        console.error(
          JSON.stringify({
            event: "reconciliation_poll_failed",
            message: error instanceof Error ? error.name : "unknown",
          }),
        );
        return { requested: 0, imported: 0 };
      });
    reconciliationLookupsTotal += requested;
    reconciliationImportsTotal += imported;
  }

  async function reconcileEvidence() {
    await supplierInbox.apply(reconciliationBatch, reconciliationStop.signal);
    if (reconciliationStop.signal.aborted) return;
    const { receipts, waivers } = await ledger.processReconciliation(reconciliationBatch);
    reconciledReceiptsTotal += receipts;
    reconciledWaiversTotal += waivers;
  }

  function ensureLeadership(): Promise<boolean> {
    leadershipCheck ??= checkLeadership().finally(() => {
      leadershipCheck = null;
    });
    return leadershipCheck;
  }

  function revokeLeadership(): void {
    hasLeadership = false;
    leadershipProbe?.abort();
    leadershipProbe = undefined;
  }

  async function checkLeadership(): Promise<boolean> {
    if (stopped) return false;
    if (hasLeadership && reservedConn) {
      try {
        const [lock] = await reservedConn`SELECT NOT pg_is_in_recovery() AND EXISTS (
          SELECT FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid()
            AND objsubid = 1 AND ((classid::bigint << 32) | objid::bigint) = ${leaseKey}
            AND mode = 'ExclusiveLock' AND granted
        ) AS held`;
        if (lock?.held) return true;
        throw new Error("Worker session no longer owns the ledger lock");
      } catch {
        revokeLeadership();
        try {
          reservedConn.release();
        } catch {
          void 0;
        }
        reservedConn = null;
      }
    }
    try {
      if (!reservedConn) {
        reservedConn = await db.reserve();
      }
      const rows = await reservedConn`SELECT CASE WHEN NOT pg_is_in_recovery()
        AND current_setting('transaction_read_only') = 'off'
        THEN pg_try_advisory_lock(${leaseKey}) ELSE false END AS locked`;
      hasLeadership = Boolean(rows[0]?.locked);
      if (!hasLeadership) {
        reservedConn.release();
        reservedConn = null;
      }
      if (hasLeadership) leadershipProbe = new AbortController();
      return hasLeadership;
    } catch {
      revokeLeadership();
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

  async function releaseLeadership(): Promise<void> {
    const wasLeader = hasLeadership;
    revokeLeadership();
    if (!reservedConn) return;
    const conn = reservedConn;
    reservedConn = null;
    try {
      if (wasLeader) {
        await conn`SELECT pg_advisory_unlock(${leaseKey})`;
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

  async function rebalanceImbalancedSuppliers(): Promise<number> {
    const candidates = await db`
      SELECT account_id, currency
      FROM public.supplier_cells
      GROUP BY account_id, currency
      HAVING sum(balance_atoms - reserved_atoms) > 0
         AND min(balance_atoms - reserved_atoms) * 4 < max(balance_atoms - reserved_atoms)
      LIMIT 32
    `;
    let count = 0;
    for (const row of candidates) {
      const ok = await ledger.rebalanceSupplierCells(String(row.account_id), String(row.currency));
      if (ok) count++;
    }
    return count;
  }

  async function deliverOutboxBatch(limit = 500): Promise<number> {
    if (!options.businessWebhookUrl) return 0;
    const batch = await ledger.claimOutboxEvents(consumerName, limit);
    if (batch.events.length === 0) return 0;
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (options.businessWebhookToken) {
      headers.authorization = `Bearer ${options.businessWebhookToken}`;
    }
    const res = await fetchImpl(options.businessWebhookUrl, {
      method: "POST",
      headers,
      body: JSON.stringify({
        consumer: consumerName,
        events: batch.events,
      }),
      signal: AbortSignal.timeout(5000),
    });
    await res.body?.cancel().catch(() => undefined);
    if (!res.ok) throw new Error(`Outbox HTTP delivery failed with status ${res.status}`);
    const lastSeq = batch.events.at(-1)!.seq;
    if (!(await ledger.ackOutboxEvents(consumerName, batch.lease_token, lastSeq))) {
      throw new Error("Outbox acknowledgement no longer owns the claimed batch");
    }
    lastSuccessfulDelivery = new Date().toISOString();
    return batch.events.length;
  }

  async function ensurePartitions(): Promise<string[]> {
    const months = currentAndNextMonths();
    for (const m of months) {
      await prepareLedgerMonth(db, m);
    }
    return months;
  }

  async function drainExpired(budgetMs: number): Promise<{ holds: number; leases: number }> {
    const holdBatch = 500;
    const leaseBatch = 100;
    const until = performance.now() + budgetMs;
    let holds = 0;
    let leases = 0;
    let moreHolds = true;
    let moreLeases = true;
    do {
      if (stopped || !hasLeadership) break;
      if (moreHolds) {
        const h = await ledger.sweepTimedOutHolds(holdBatch);
        holds += h;
        sweptHoldsTotal += h;
        moreHolds = h >= holdBatch;
      }
      if (stopped || !hasLeadership) break;
      if (moreLeases) {
        const l = await ledger.sweepExpiredLeases(leaseBatch);
        leases += l;
        sweptLeasesTotal += l;
        moreLeases = l >= leaseBatch;
      }
    } while ((moreHolds || moreLeases) && !stopped && hasLeadership && performance.now() < until);
    return { holds, leases };
  }

  async function runPruneHotTables(now = new Date()): Promise<PruneLedgerHotTablesResult> {
    const nowMs = now.getTime();
    const res = await pruneLedgerHotTables(db, {
      settledHoldCutoff: new Date(nowMs - ledgerPruneConfig.settledHoldRetentionHours * 3_600_000),
      outboxCutoff: new Date(nowMs - ledgerPruneConfig.outboxRetentionHours * 3_600_000),
      requestLogCutoff: new Date(nowMs - ledgerPruneConfig.requestLogRetentionDays * 86_400_000),
      batchLimit: ledgerPruneConfig.batchLimit,
    });
    prunedHoldsTotal += res.pruned_holds;
    prunedOutboxTotal += res.pruned_outbox;
    prunedRequestLogsTotal += res.pruned_request_logs;
    return res;
  }

  async function pruneHotTables(now = new Date()): Promise<PruneLedgerHotTablesResult> {
    if (!(await ensureLeadership())) {
      return { pruned_holds: 0, pruned_outbox: 0, pruned_request_logs: 0 };
    }
    return runPruneHotTables(now);
  }

  async function maintainLedger() {
    const expiredWallets = await ledger.expireAllLots(100);
    await ledger.sweepClosedEnterpriseAllocations(100);
    const collectedDebts = await ledger.collectAllDebts(100);
    const rebalancedAccounts = await rebalanceImbalancedSuppliers();
    await asyncTasks.expireTaskAdmissions();
    await asyncTasks.expireStaleTasks(2 * 3_600_000, 100);
    if (ledgerPruneConfig.enabled) {
      await runPruneHotTables();
    }
    return {
      expired_wallets: expiredWallets,
      collected_debts: collectedDebts,
      rebalanced_accounts: rebalancedAccounts,
    };
  }

  function probeAsLeader(): Promise<void> {
    if (!options.probeChannels) return Promise.resolve();
    const probe = options.probeChannels;
    activeProbe ??= (async () => {
      if (!(await ensureLeadership())) return;
      const term = leadershipProbe;
      if (!term || stopped) return;
      const heartbeat = setInterval(
        () => void ensureLeadership(),
        Math.min(options.probeIntervalMs ?? 5_000, 1000),
      );
      heartbeat.unref();
      try {
        const count = await probe(term.signal);
        if (!term.signal.aborted) probedChannelsTotal += count;
      } finally {
        clearInterval(heartbeat);
      }
    })().finally(() => {
      activeProbe = undefined;
    });
    return activeProbe;
  }

  async function runOnce(includePartitions = true): Promise<WorkerTickStats> {
    const leader = await ensureLeadership();
    if (!leader) {
      return {
        is_leader: false,
        swept_holds: 0,
        swept_leases: 0,
        expired_wallets: 0,
        collected_debts: 0,
        rebalanced_accounts: 0,
        delivered_outbox_events: 0,
        prepared_months: [],
      };
    }
    const swept = await drainExpired(1000);
    const swept_holds = swept.holds;
    const swept_leases = swept.leases;
    lastSuccessfulSweep = new Date().toISOString();
    await pollEvidence();
    await reconcileEvidence();
    const maintenance = await maintainLedger();
    const delivered_outbox_events = await deliverOutboxBatch();
    await probeAsLeader().catch(() => undefined);
    const prepared_months = includePartitions ? await ensurePartitions() : [];
    return {
      is_leader: true,
      swept_holds,
      swept_leases,
      ...maintenance,
      delivered_outbox_events,
      prepared_months,
    };
  }

  function scheduleTask(
    fn: () => Promise<unknown>,
    intervalMs: number,
    lane: keyof typeof lanes = "ledger",
  ): void {
    let pending = false;
    const timer = setInterval(() => {
      if (stopped || pending) return;
      pending = true;
      lanes[lane] = lanes[lane]
        .then(async () => {
          if (stopped) return;
          await fn();
        })
        .catch((err: unknown) => {
          console.error(
            JSON.stringify({
              service: "worker",
              level: "error",
              error: err instanceof Error ? err.message : String(err),
            }),
          );
        })
        .finally(() => {
          pending = false;
        });
    }, intervalMs);
    timers.push(timer);
  }

  return {
    isLeader(): boolean {
      return hasLeadership;
    },

    status() {
      return {
        leader: hasLeadership,
        last_successful_sweep: lastSuccessfulSweep,
        last_successful_delivery: lastSuccessfulDelivery,
      };
    },

    metrics(): string {
      const values = {
        leader: Number(hasLeadership),
        last_successful_sweep_timestamp_seconds: lastSuccessfulSweep
          ? Date.parse(lastSuccessfulSweep) / 1000
          : 0,
        last_successful_delivery_timestamp_seconds: lastSuccessfulDelivery
          ? Date.parse(lastSuccessfulDelivery) / 1000
          : 0,
        outbox_enabled: Number(Boolean(options.businessWebhookUrl)),
        outbox_delivery_failures_total: deliveryFailures,
        swept_holds_total: sweptHoldsTotal,
        swept_leases_total: sweptLeasesTotal,
        reconciliation_receipts_processed_total: reconciledReceiptsTotal,
        reconciliation_waivers_total: reconciledWaiversTotal,
        reconciliation_lookups_total: reconciliationLookupsTotal,
        reconciliation_imports_total: reconciliationImportsTotal,
        channel_probes_total: probedChannelsTotal,
        channel_health_pruned_rows_total: prunedHealthRowsTotal,
        ledger_prune_enabled: Number(ledgerPruneConfig.enabled),
        pruned_holds_total: prunedHoldsTotal,
        pruned_outbox_total: prunedOutboxTotal,
        pruned_request_logs_total: prunedRequestLogsTotal,
        operations_sample_timestamp_seconds: lastOperationsSample,
        ...operationsSample,
      };
      return Object.entries(values)
        .map(([key, value]) => `stg_worker_${key} ${value}\n`)
        .join("");
    },

    runOnce,
    pruneHotTables,

    async start(): Promise<void> {
      if (running) return;
      if (reconciliationStop.signal.aborted) {
        reconciliationStop = new AbortController();
        receiptPoller = createReconciliationPoller(
          ledger,
          accounting,
          supplierInbox,
          options.supplierPoll?.env,
          options.supplierPoll?.transport,
        );
      }
      running = true;
      stopped = false;
      const leader = await ensureLeadership();
      if (leader) {
        await ensurePartitions().catch(() => undefined);
      }
      if (stopped) return;
      const sweepIntervalMs = options.sweepIntervalMs ?? 2000;
      scheduleTask(async () => {
        if (await ensureLeadership()) {
          await drainExpired(Math.min(sweepIntervalMs, 1000));
          if (hasLeadership) lastSuccessfulSweep = new Date().toISOString();
        }
      }, sweepIntervalMs);
      scheduleTask(
        async () => {
          if (await ensureLeadership()) await pollEvidence();
        },
        reconciliationInterval,
        "supplierPolling",
      );
      scheduleTask(
        async () => {
          if (await ensureLeadership()) await reconcileEvidence();
        },
        reconciliationInterval,
        "reconciliation",
      );
      scheduleTask(
        async () => {
          if (!hasLeadership) return;
          const monitorConsumer = options.businessWebhookUrl ? consumerName : null;
          const [row] = await db`SELECT * FROM public.operations_health(${monitorConsumer}::text)`;
          operationsSample = Object.fromEntries(
            Object.entries(row ?? {}).map(([key, value]) => [
              `${key}_timestamp_seconds`,
              Number(value),
            ]),
          );
          lastOperationsSample = Date.now() / 1000;
        },
        options.monitorIntervalMs ?? 15_000,
        "monitoring",
      );
      scheduleTask(async () => {
        if (await ensureLeadership()) await maintainLedger();
      }, options.maintenanceIntervalMs ?? 15_000);
      if (options.businessWebhookUrl) {
        scheduleTask(
          async () => {
            if (!(await ensureLeadership())) return;
            const until = performance.now() + (options.outboxIntervalMs ?? 1000);
            const batchSize = 500;
            try {
              do {
                if ((await deliverOutboxBatch(batchSize)) < batchSize) break;
              } while (!stopped && performance.now() < until);
            } catch (error) {
              deliveryFailures++;
              throw error;
            }
          },
          options.outboxIntervalMs ?? 1000,
          "outbox",
        );
      }
      if (options.probeChannels) {
        scheduleTask(probeAsLeader, options.probeIntervalMs ?? 5_000, "probing");
      }
      scheduleTask(async () => {
        if (await ensureLeadership()) {
          await ensurePartitions();
          await configNodes.pruneStaleNodes(24).catch(() => undefined);
          const pruned = await channelHealth
            .pruneExpired(healthRetentionDays)
            .catch(() => ({ deleted_rollups: 0, deleted_events: 0 }));
          prunedHealthRowsTotal += pruned.deleted_rollups + pruned.deleted_events;
        }
      }, options.partitionIntervalMs ?? 3_600_000);
    },

    async stop(): Promise<void> {
      stopped = true;
      running = false;
      reconciliationStop.abort();
      leadershipProbe?.abort();
      for (const t of timers) clearInterval(t);
      timers.length = 0;
      await Promise.all([...Object.values(lanes), activeProbe?.catch(() => undefined)]);
      await leadershipCheck;
      receiptPoller.close();
      await ledger.drain();
      await releaseLeadership();
    },
  };
}
