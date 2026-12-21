import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { SQL } from "bun";

export async function findFreePort(): Promise<number> {
  return new Promise((resolvePort, rejectPort) => {
    const srv = createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolvePort(port));
    });
    srv.on("error", rejectPort);
  });
}

export async function waitForJson(url: string): Promise<Record<string, unknown>> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return (await res.json()) as Record<string, unknown>;
    } catch {
      void 0;
    }
    await Bun.sleep(100);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

export function runSync(cwd: string, args: string[], env: Record<string, string>): Promise<void> {
  return new Promise((done, fail) => {
    const proc = spawn(process.execPath, args, { cwd, env, stdio: "inherit" });
    proc.on("exit", (code) => {
      if (code === 0) done();
      else fail(new Error(`Exited ${code}: ${args.join(" ")}`));
    });
  });
}

export async function runPgBin(pgBinDir: string, name: string, args: string[]): Promise<void> {
  const proc = Bun.spawn([join(pgBinDir, name), ...args], { stdout: "pipe", stderr: "pipe" });
  const [code, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  if (code !== 0) throw new Error(`${name} failed (${code}): ${stdout} ${stderr}`);
}

export async function stopProcesses(procs: ReturnType<typeof spawn>[]): Promise<void> {
  const running = procs.filter(
    (proc) => proc.pid && proc.exitCode === null && proc.signalCode === null,
  );
  const exits = Promise.all(
    running.map(
      (proc) => new Promise<void>((resolveExit) => proc.once("exit", () => resolveExit())),
    ),
  );
  for (const proc of running) proc.kill("SIGTERM");
  await Promise.race([exits, sleep(12_000, undefined, { ref: false })]);
  for (const proc of running) {
    if (proc.exitCode === null && proc.signalCode === null) proc.kill("SIGKILL");
  }
  await exits;
}

export function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p));
  return Number(sorted[idx]!.toFixed(2));
}

export const pgBin = process.env.PG_TOOLS_DIRECTORY ?? resolve(".local/toolchain/pg17/bin");

export type WalCompressionMode = "off" | "pglz" | "lz4" | "zstd";

export function detectWalCompressionCodec(): "lz4" | "pglz" {
  const probe = spawnSync(join(pgBin, "pg_config"), ["--configure"], { encoding: "utf8" });
  return probe.status === 0 &&
    typeof probe.stdout === "string" &&
    probe.stdout.includes("--with-lz4")
    ? "lz4"
    : "pglz";
}

export function resolveWalCompression(raw: string | undefined): WalCompressionMode {
  if (!raw || raw === "auto") return detectWalCompressionCodec();
  if (raw === "off" || raw === "pglz" || raw === "lz4" || raw === "zstd") return raw;
  throw new Error("BENCH_WAL_COMPRESSION must be auto, off, pglz, lz4, or zstd");
}

export type KeySpendWindowMode = "DAILY" | "MONTHLY" | "LIFETIME";

export type LedgerV5BenchOptions = {
  ledgerReservationMode: "strict" | "leased_fast";
  leasedFastMinHeadroomMultiplier: number;
  outboxCoalescingMode: "per_event" | "batch";
  requestLogMode: "sync" | "async" | "errors_only";
  idempotency: boolean;
  hotWalletShare: number;
  keySpendLimitAtoms: string | undefined;
  keySpendWindow: KeySpendWindowMode;
  settlementLanes: 1 | 2 | 4 | undefined;
  gatewayEnv: Record<string, string>;
  optionsFields: {
    ledger_reservation_mode: "strict" | "leased_fast";
    leased_fast_min_headroom_multiplier: number;
    outbox_coalescing_mode: "per_event" | "batch";
    request_log_mode: "sync" | "async" | "errors_only";
    idempotency: boolean;
    hot_wallet_share: number;
    key_spend_limit_atoms?: string;
    key_spend_window?: KeySpendWindowMode;
    settlement_lanes?: 1 | 2 | 4;
  };
};

export function parseLedgerV5BenchEnv(
  env: Record<string, string | undefined> = process.env,
): LedgerV5BenchOptions {
  const ledgerReservationMode = env.BENCH_RESERVATION_MODE ?? "strict";
  if (ledgerReservationMode !== "strict" && ledgerReservationMode !== "leased_fast") {
    throw new Error("BENCH_RESERVATION_MODE must be strict or leased_fast");
  }
  const rawHeadroom = env.BENCH_HEADROOM_MULTIPLIER;
  const leasedFastMinHeadroomMultiplier =
    rawHeadroom === undefined ? 10 : /^\d+$/.test(rawHeadroom) ? Number(rawHeadroom) : NaN;
  if (
    !Number.isSafeInteger(leasedFastMinHeadroomMultiplier) ||
    leasedFastMinHeadroomMultiplier < 1 ||
    leasedFastMinHeadroomMultiplier > 1000
  ) {
    throw new Error("BENCH_HEADROOM_MULTIPLIER must be an integer between 1 and 1000");
  }
  const outboxCoalescingMode = env.BENCH_OUTBOX_COALESCING ?? "per_event";
  if (outboxCoalescingMode !== "per_event" && outboxCoalescingMode !== "batch") {
    throw new Error("BENCH_OUTBOX_COALESCING must be per_event or batch");
  }
  const requestLogMode = env.BENCH_REQUEST_LOG_MODE ?? "sync";
  if (requestLogMode !== "sync" && requestLogMode !== "async" && requestLogMode !== "errors_only") {
    throw new Error("BENCH_REQUEST_LOG_MODE must be sync, async, or errors_only");
  }
  const idempotency = env.BENCH_IDEMPOTENCY === "1" || env.BENCH_IDEMPOTENCY === "true";
  const rawHotShare = env.BENCH_HOT_WALLET_SHARE;
  const hotWalletShare = rawHotShare === undefined || rawHotShare === "" ? 0 : Number(rawHotShare);
  if (!Number.isFinite(hotWalletShare) || hotWalletShare < 0 || hotWalletShare > 1) {
    throw new Error("BENCH_HOT_WALLET_SHARE must be a number between 0 and 1");
  }
  const rawKeySpendLimit = env.BENCH_KEY_SPEND_LIMIT_ATOMS;
  const keySpendLimitAtoms =
    rawKeySpendLimit === undefined || rawKeySpendLimit === "" ? undefined : rawKeySpendLimit;
  if (keySpendLimitAtoms !== undefined && !/^[1-9]\d{0,37}$/.test(keySpendLimitAtoms)) {
    throw new Error("BENCH_KEY_SPEND_LIMIT_ATOMS must be a positive integer string");
  }
  const keySpendWindow = env.BENCH_KEY_SPEND_WINDOW ?? "DAILY";
  if (keySpendWindow !== "DAILY" && keySpendWindow !== "MONTHLY" && keySpendWindow !== "LIFETIME") {
    throw new Error("BENCH_KEY_SPEND_WINDOW must be DAILY, MONTHLY, or LIFETIME");
  }
  const rawLanes = env.BENCH_SETTLEMENT_LANES;
  let settlementLanes: 1 | 2 | 4 | undefined;
  if (rawLanes !== undefined && rawLanes !== "") {
    if (rawLanes === "1") settlementLanes = 1;
    else if (rawLanes === "2") settlementLanes = 2;
    else if (rawLanes === "4") settlementLanes = 4;
    else throw new Error("BENCH_SETTLEMENT_LANES must be 1, 2, or 4");
  }
  return {
    ledgerReservationMode,
    leasedFastMinHeadroomMultiplier,
    outboxCoalescingMode,
    requestLogMode,
    idempotency,
    hotWalletShare,
    keySpendLimitAtoms,
    keySpendWindow,
    settlementLanes,
    gatewayEnv: {
      LEDGER_RESERVATION_MODE: ledgerReservationMode,
      LEASED_FAST_MIN_HEADROOM_MULTIPLIER: String(leasedFastMinHeadroomMultiplier),
      OUTBOX_COALESCING_MODE: outboxCoalescingMode,
      REQUEST_LOG_MODE: requestLogMode,
      ...(settlementLanes !== undefined
        ? { LEDGER_SETTLEMENT_LANES: String(settlementLanes) }
        : {}),
    },
    optionsFields: {
      ledger_reservation_mode: ledgerReservationMode,
      leased_fast_min_headroom_multiplier: leasedFastMinHeadroomMultiplier,
      outbox_coalescing_mode: outboxCoalescingMode,
      request_log_mode: requestLogMode,
      idempotency,
      hot_wallet_share: hotWalletShare,
      ...(keySpendLimitAtoms !== undefined
        ? { key_spend_limit_atoms: keySpendLimitAtoms, key_spend_window: keySpendWindow }
        : {}),
      ...(settlementLanes !== undefined ? { settlement_lanes: settlementLanes } : {}),
    },
  };
}

export function resolveRedisServerBin(): string {
  if (process.env.DURABILITY_REDIS_SERVER) return process.env.DURABILITY_REDIS_SERVER;
  const local = resolve(".local/toolchain/redis74/bin/redis-server");
  if (existsSync(local)) return local;
  const fromPath = Bun.which("redis-server");
  if (fromPath) return fromPath;
  throw new Error("Could not locate redis-server binary");
}

export async function queryLeaseFastPathSummary(db: SQL) {
  const [row] = await db<
    {
      total_charges: number;
      holdless_charges: number;
      leased_holds: number;
      direct_holds: number;
    }[]
  >`
    SELECT
      count(*)::int AS total_charges,
      count(*) FILTER (WHERE h.request_id IS NULL)::int AS holdless_charges,
      count(*) FILTER (WHERE h.request_id IS NOT NULL AND h.wallet_lease_id IS NOT NULL)::int AS leased_holds,
      count(*) FILTER (WHERE h.request_id IS NOT NULL AND h.wallet_lease_id IS NULL)::int AS direct_holds
    FROM public.billing_charges c
    LEFT JOIN public.billing_holds h ON h.request_id = c.request_id
  `;
  if (!row) throw new Error("Missing lease fast path summary");
  const total = row.total_charges;
  const leaseHits = row.holdless_charges + row.leased_holds;
  return {
    total_charges: total,
    holdless_charges: row.holdless_charges,
    leased_holds: row.leased_holds,
    direct_holds: row.direct_holds,
    lease_hit_rate_pct: total > 0 ? Number(((leaseHits * 100) / total).toFixed(2)) : 0,
  };
}

export async function countActiveLeases(db: SQL): Promise<number> {
  const [row] = await db<{ n: number }[]>`
    SELECT (
      (SELECT count(*) FROM public.wallet_leases WHERE state = 'ACTIVE') +
      (SELECT count(*) FROM public.supplier_leases WHERE state = 'ACTIVE') +
      (SELECT count(*) FROM public.api_key_leases WHERE state = 'ACTIVE')
    )::int AS n
  `;
  return row!.n;
}

export async function queryKeySpendReconciliation(db: SQL): Promise<{
  key_spent_atoms: string;
  charge_customer_atoms: string;
  reconciled: boolean;
}> {
  const [row] = await db<{ key_spent: string; charge_atoms: string }[]>`
    SELECT
      coalesce((SELECT sum(spent_atoms) FROM public.api_keys), 0)::text AS key_spent,
      coalesce((SELECT sum(customer_atoms) FROM public.billing_charges WHERE outcome = 'SETTLED'), 0)::text AS charge_atoms
  `;
  const keySpent = row?.key_spent ?? "0";
  const chargeAtoms = row?.charge_atoms ?? "0";
  return {
    key_spent_atoms: keySpent,
    charge_customer_atoms: chargeAtoms,
    reconciled: keySpent === chargeAtoms,
  };
}

export function countAckedOutboxItems(
  events: readonly { kind?: string; payload?: Record<string, unknown> }[],
): number {
  let total = 0;
  for (const ev of events) {
    if (ev.kind === "billing.settled_batch") {
      const rows = ev.payload?.rows;
      const items = ev.payload?.items;
      const count = ev.payload?.count;
      const derived = Array.isArray(rows)
        ? rows.length
        : Array.isArray(items)
          ? items.length
          : count;
      const n = Number(derived ?? 1);
      total += Number.isFinite(n) && n >= 0 ? Math.trunc(n) : 1;
    } else {
      total += 1;
    }
  }
  return total;
}
