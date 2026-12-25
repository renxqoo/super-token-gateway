import { createRedisQuotaGuard, drainUsageDailyRollups } from "@gateway/billing";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runScenarioC6, type C6Result } from "./bench-prod-c6.ts";
import {
  BENCH_ENCRYPTION_KEYS,
  BENCH_KEY_PEPPER,
  baseChildEnv,
  cleanupTempDir,
  countUsageCharges,
  findFreePort,
  formatConservationSummary,
  getCurrentWalLsn,
  measureWalBytes,
  percentileMsFromUs,
  seedBenchCatalogAndTenants,
  spawnBunScript,
  spawnExecutable,
  startIsolatedPg17,
  startIsolatedRedis,
  stopProcesses,
  verifyConservationStrict,
  waitForDrainedHolds,
  waitForJson,
  type BenchTenant,
  type IsolatedPgCluster,
  type IsolatedRedis,
} from "./bench-prod-runtime.ts";
import type {
  BenchWorkerConfig,
  BenchWorkerResult,
  WorkerSlotAssignment,
} from "./bench-prod-worker.ts";

type ScenarioId = "c1" | "c2" | "c3" | "c4" | "c5" | "c6";

type LoadScenarioSpec = {
  readonly id: Exclude<ScenarioId, "c6">;
  readonly label: "C1" | "C2" | "C3" | "C4" | "C5";
  readonly gatewayNodes: 1 | 2;
  readonly startWorker: boolean;
  readonly orgCount: number;
  readonly concurrency: number;
  readonly durationMs: number;
  readonly warmupMs: number;
  readonly upstreamDelayMs: number;
  readonly dailySpendLimitAtoms: bigint | null;
  readonly hotspotSkew: boolean;
  readonly workerProcesses: number;
  readonly thresholds: {
    readonly minRps?: number;
    readonly maxP50Ms?: number;
    readonly maxP99Ms?: number;
    readonly maxWalBytesPerReq?: number;
    readonly maxTailDriftRatio?: number;
    readonly verifyConservation: boolean;
  };
};

type LoadScenarioReport = {
  readonly scenario: "C1" | "C2" | "C3" | "C4" | "C5";
  readonly gateway_nodes: number;
  readonly worker_enabled: boolean;
  readonly redis_enabled: true;
  readonly tenant_affinity: boolean;
  readonly org_count: number;
  readonly concurrency: number;
  readonly duration_ms: number;
  readonly upstream_delay_ms: number;
  readonly ok_requests: number;
  readonly settled_charges_delta: number;
  readonly errors: number;
  readonly duplicates: number;
  readonly error_samples: readonly string[];
  readonly elapsed_ms: number;
  readonly rps: number;
  readonly p50_ms: number;
  readonly p95_ms: number;
  readonly p99_ms: number;
  readonly first_half_p99_ms: number;
  readonly second_half_p99_ms: number;
  readonly tail_drift_ratio: number;
  readonly wal_bytes: string;
  readonly wal_bytes_per_req: number;
  readonly hotspot_traffic_share?: number;
  readonly worker_rollup_rows_processed?: number;
  readonly worker_orphan_holds_swept?: number;
  readonly rollup_drift_atoms?: string;
  readonly conservation: ReturnType<typeof formatConservationSummary>;
  readonly pass: boolean;
};

const LOAD_SPECS: Record<Exclude<ScenarioId, "c6">, LoadScenarioSpec> = {
  c1: {
    id: "c1",
    label: "C1",
    gatewayNodes: 1,
    startWorker: false,
    orgCount: 32,
    concurrency: 32,
    durationMs: 5_000,
    warmupMs: 1_500,
    upstreamDelayMs: 0,
    dailySpendLimitAtoms: null,
    hotspotSkew: false,
    workerProcesses: 1,
    thresholds: {
      maxP50Ms: 3.5,
      maxP99Ms: 8.0,
      verifyConservation: true,
    },
  },
  c2: {
    id: "c2",
    label: "C2",
    gatewayNodes: 1,
    startWorker: false,
    orgCount: 32,
    concurrency: 1_024,
    durationMs: 5_000,
    warmupMs: 1_500,
    upstreamDelayMs: 0,
    dailySpendLimitAtoms: null,
    hotspotSkew: false,
    workerProcesses: 4,
    thresholds: {
      minRps: 15_000,
      maxWalBytesPerReq: 900,
      verifyConservation: true,
    },
  },
  c3: {
    id: "c3",
    label: "C3",
    gatewayNodes: 2,
    startWorker: false,
    orgCount: 32,
    concurrency: 1_024,
    durationMs: 5_000,
    warmupMs: 1_500,
    upstreamDelayMs: 0,
    dailySpendLimitAtoms: null,
    hotspotSkew: false,
    workerProcesses: 4,
    thresholds: {
      minRps: 22_000,
      maxWalBytesPerReq: 900,
      verifyConservation: true,
    },
  },
  c4: {
    id: "c4",
    label: "C4",
    gatewayNodes: 1,
    startWorker: false,
    orgCount: 100,
    concurrency: 512,
    durationMs: 5_000,
    warmupMs: 1_500,
    upstreamDelayMs: 0,
    dailySpendLimitAtoms: 10_000_000_000_000n,
    hotspotSkew: true,
    workerProcesses: 4,
    thresholds: {
      minRps: 14_000,
      maxP99Ms: 50.0,
      maxWalBytesPerReq: 1_100,
      verifyConservation: true,
    },
  },
  c5: {
    id: "c5",
    label: "C5",
    gatewayNodes: 2,
    startWorker: true,
    orgCount: 100,
    concurrency: 2_048,
    durationMs: 60_000,
    warmupMs: 2_000,
    upstreamDelayMs: 150,
    dailySpendLimitAtoms: 10_000_000_000_000n,
    hotspotSkew: true,
    workerProcesses: 4,
    thresholds: {
      maxTailDriftRatio: 1.25,
      verifyConservation: true,
    },
  },
};

function parseScenarioList(): ScenarioId[] {
  const arg = process.argv.find((a) => a.startsWith("--scenario="));
  const raw = (arg ? arg.slice("--scenario=".length) : "all").trim().toLowerCase();
  if (raw === "all") return ["c1", "c2", "c3", "c4", "c5", "c6"];
  const valid = new Set<ScenarioId>(["c1", "c2", "c3", "c4", "c5", "c6"]);
  const parts = raw.split(",").map((s) => s.trim()) as ScenarioId[];
  for (const p of parts) {
    if (!valid.has(p)) {
      throw new Error(`Unknown scenario '${p}'. Expected all | c1 | c2 | c3 | c4 | c5 | c6`);
    }
  }
  return parts;
}

function buildSlotAssignments(
  spec: LoadScenarioSpec,
  tenants: readonly BenchTenant[],
  gwPorts: readonly number[],
): WorkerSlotAssignment[] {
  const slots: WorkerSlotAssignment[] = [];
  const gwCount = gwPorts.length;

  for (let slotIdx = 0; slotIdx < spec.concurrency; slotIdx++) {
    const gwIdx = slotIdx % gwCount;
    const port = gwPorts[gwIdx]!;
    if (!spec.hotspotSkew) {
      const eligible = tenants.filter((t) => t.index % gwCount === gwIdx);
      const rank = Math.floor(slotIdx / gwCount);
      const primary = eligible[rank % eligible.length]!;
      slots.push({ port, rawKeys: [primary.rawKey] });
    } else {
      const rank = Math.floor(slotIdx / gwCount);
      const hotIdx = gwCount === 1 ? rank % 2 : gwIdx;
      const cold = tenants.filter((t) => t.index >= 2 && t.index % gwCount === gwIdx);
      const start = rank % cold.length;
      const rotated = [...cold.slice(start), ...cold.slice(0, start)].map((t) => t.rawKey);
      slots.push({
        port,
        hotspotKey: tenants[hotIdx]!.rawKey,
        rawKeys: rotated,
      });
    }
  }
  return slots;
}

async function readUint32File(path: string): Promise<Uint32Array> {
  const bytes = await Bun.file(path).bytes();
  const aligned = new Uint8Array(bytes.byteLength);
  aligned.set(bytes);
  return new Uint32Array(aligned.buffer);
}

function mergeAndSortUs(arrays: readonly Uint32Array[]): Uint32Array {
  let total = 0;
  for (const a of arrays) total += a.length;
  const out = new Uint32Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.length;
  }
  out.sort();
  return out;
}

type ManagedWorker = {
  readonly proc: ChildProcess;
  readonly warmed: Promise<void>;
  readonly done: Promise<BenchWorkerResult>;
  sendGo(): void;
};

function spawnLoadWorker(configPath: string): ManagedWorker {
  const proc = spawn(
    process.execPath,
    ["--no-env-file", resolve("scripts/bench-prod-worker.ts"), `--config=${configPath}`],
    {
      cwd: process.cwd(),
      env: baseChildEnv(),
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  let resolveWarmed!: () => void;
  let rejectWarmed!: (err: Error) => void;
  let resolveDone!: (res: BenchWorkerResult) => void;
  let rejectDone!: (err: Error) => void;
  let isWarmed = false;
  let isDone = false;

  const warmed = new Promise<void>((res, rej) => {
    resolveWarmed = res;
    rejectWarmed = rej;
  });
  const done = new Promise<BenchWorkerResult>((res, rej) => {
    resolveDone = res;
    rejectDone = rej;
  });

  let stdoutBuf = "";
  proc.stdout?.on("data", (chunk: Buffer) => {
    stdoutBuf += chunk.toString("utf8");
    for (;;) {
      const nl = stdoutBuf.indexOf("\n");
      if (nl === -1) break;
      const line = stdoutBuf.slice(0, nl).trim();
      stdoutBuf = stdoutBuf.slice(nl + 1);
      if (!line) continue;
      const msg = JSON.parse(line) as { event: string; result?: BenchWorkerResult };
      if (msg.event === "warmed" && !isWarmed) {
        isWarmed = true;
        resolveWarmed();
      } else if (msg.event === "done" && msg.result && !isDone) {
        isDone = true;
        resolveDone(msg.result);
      }
    }
  });
  let stderrTail = "";
  proc.stderr?.on("data", (chunk: Buffer) => {
    stderrTail += chunk.toString("utf8");
  });
  proc.on("exit", (code) => {
    const err = new Error(`Load worker exited ${String(code)}: ${stderrTail.slice(-400)}`);
    if (!isWarmed) rejectWarmed(err);
    if (!isDone) rejectDone(err);
  });

  return {
    proc,
    warmed,
    done,
    sendGo() {
      proc.stdin?.write("go\n");
      proc.stdin?.end();
    },
  };
}

function resolveBuiltServiceLauncher(service: "gateway" | "worker"): {
  readonly mode: "aot" | "esm";
  readonly spawn: (env: Record<string, string>) => ChildProcess;
} {
  if (existsSync(resolve("dist/bin/stg-server"))) {
    return {
      mode: "aot",
      spawn: (env) => spawnExecutable("dist/bin/stg-server", [service], env),
    };
  }
  const esmPath = `dist/${service}/main.js`;
  if (existsSync(resolve(esmPath))) {
    return {
      mode: "esm",
      spawn: (env) => spawnBunScript(esmPath, [], env),
    };
  }
  throw new Error(`Missing built artifact for ${service}. Run 'bun run build' first.`);
}

async function runLoadScenario(
  pg: IsolatedPgCluster,
  redis: IsolatedRedis,
  tempDir: string,
  spec: LoadScenarioSpec,
): Promise<LoadScenarioReport> {
  const dbName = `stg_v6_bench_${spec.id}`;
  const redisPrefix = `stg_b_${spec.id}`;
  await redis.flushAll();
  const { url: dbUrl, db } = await pg.createDatabase(dbName);
  const quotaGuard = createRedisQuotaGuard(redis.url, { keyPrefix: redisPrefix });
  const procs: ChildProcess[] = [];

  try {
    const mockPort = await findFreePort();
    const mockProc = spawnBunScript(
      "scripts/bench-prod-mock.ts",
      [`--port=${mockPort}`, `--delay-ms=${spec.upstreamDelayMs}`],
      {},
    );
    procs.push(mockProc);
    const mockBaseUrl = `http://127.0.0.1:${mockPort}`;
    await waitForJson(`${mockBaseUrl}/healthz`, 15_000);

    const { tenants } = await seedBenchCatalogAndTenants({
      db,
      quotaGuard,
      upstreamBaseUrl: mockBaseUrl,
      orgCount: spec.orgCount,
      dailySpendLimitAtoms: spec.dailySpendLimitAtoms,
      orgMaxConcurrency: Math.max(4096, spec.concurrency),
    });

    const gwPorts: number[] = [];
    const gwLauncher = resolveBuiltServiceLauncher("gateway");
    for (let i = 0; i < spec.gatewayNodes; i++) {
      const gwPort = await findFreePort();
      gwPorts.push(gwPort);
      const gwProc = gwLauncher.spawn({
        DATABASE_URL: dbUrl,
        REDIS_URL: redis.url,
        REDIS_KEY_PREFIX: redisPrefix,
        ENCRYPTION_KEYS: BENCH_ENCRYPTION_KEYS,
        KEY_PEPPER: BENCH_KEY_PEPPER,
        HOST: "127.0.0.1",
        PORT: String(gwPort),
        GATEWAY_INSTANCE_ID: `gw-${spec.id}-${i + 1}`,
        REQUEST_LOG_MODE: "errors_only",
        ALLOW_PRIVATE_UPSTREAM: "1",
        MAX_IN_FLIGHT: "8192",
        DB_MAX_CONNECTIONS: "12",
        SETTLEMENT_LANES: "4",
        ADAPTIVE_LOW_FLUSH_MS: "1",
        ADAPTIVE_HIGH_FLUSH_MS: "3",
        BATCH_MAX_SIZE: "256",
      });
      procs.push(gwProc);
    }

    let workerPort: number | null = null;
    if (spec.startWorker) {
      workerPort = await findFreePort();
      const workerProc = resolveBuiltServiceLauncher("worker").spawn({
        DATABASE_URL: dbUrl,
        REDIS_URL: redis.url,
        REDIS_KEY_PREFIX: redisPrefix,
        ENCRYPTION_KEYS: BENCH_ENCRYPTION_KEYS,
        HOST: "127.0.0.1",
        PORT: String(workerPort),
        WORKER_ORPHAN_SWEEP_MS: "5000",
        WORKER_RECONCILE_MS: "15000",
        WORKER_ROLLUP_MS: "1000",
        WORKER_BILLING_MAINTENANCE_MS: "30000",
        WORKER_CHANNEL_HEALTH_MS: "30000",
        ALLOW_PRIVATE_UPSTREAM: "1",
      });
      procs.push(workerProc);
      await waitForJson(`http://127.0.0.1:${workerPort}/readyz`, 15_000, (b) => b.leader === true);
    }

    await Promise.all(gwPorts.map((p) => waitForJson(`http://127.0.0.1:${p}/readyz`, 15_000)));

    const allSlots = buildSlotAssignments(spec, tenants, gwPorts);
    const workerCount = Math.min(spec.workerProcesses, allSlots.length);
    const workers: ManagedWorker[] = [];
    const firstHalfPaths: string[] = [];
    const secondHalfPaths: string[] = [];

    for (let w = 0; w < workerCount; w++) {
      const assigned = allSlots.filter((_, idx) => idx % workerCount === w);
      const firstPath = join(tempDir, `${spec.id}-w${w}-h1.bin`);
      const secondPath = join(tempDir, `${spec.id}-w${w}-h2.bin`);
      const cfgPath = join(tempDir, `${spec.id}-w${w}.json`);
      firstHalfPaths.push(firstPath);
      secondHalfPaths.push(secondPath);
      const cfg: BenchWorkerConfig = {
        workerIndex: w,
        warmupMs: spec.warmupMs,
        durationMs: spec.durationMs,
        firstHalfOutPath: firstPath,
        secondHalfOutPath: secondPath,
        slots: assigned,
      };
      await writeFile(cfgPath, JSON.stringify(cfg));
      const managed = spawnLoadWorker(cfgPath);
      procs.push(managed.proc);
      workers.push(managed);
    }

    await Promise.all(workers.map((w) => w.warmed));
    await waitForDrainedHolds(
      quotaGuard,
      tenants.map((t) => t.orgId),
      15_000,
    );

    const beforeCharges = await countUsageCharges(db);
    const startLsn = await getCurrentWalLsn(db);
    const wallStart = performance.now();

    for (const w of workers) w.sendGo();
    const results = await Promise.all(workers.map((w) => w.done));
    const wallElapsedMs = performance.now() - wallStart;

    await waitForDrainedHolds(
      quotaGuard,
      tenants.map((t) => t.orgId),
      20_000,
    );
    const walBytes = await measureWalBytes(db, startLsn);
    const afterCharges = await countUsageCharges(db);
    const settledDelta = afterCharges - beforeCharges;

    const [dupRow] = await db<{ dups: string }[]>`
      SELECT coalesce((SELECT count(*)::bigint FROM (SELECT request_id FROM public.usage_charges GROUP BY request_id HAVING count(*) > 1) d), 0)::text AS dups
    `;
    const duplicates = Number(dupRow?.dups ?? "0");

    const firstArrays = await Promise.all(firstHalfPaths.map(readUint32File));
    const secondArrays = await Promise.all(secondHalfPaths.map(readUint32File));
    const firstSorted = mergeAndSortUs(firstArrays);
    const secondSorted = mergeAndSortUs(secondArrays);
    const allSorted = mergeAndSortUs([firstSorted, secondSorted]);

    const okRequests = results.reduce((sum, r) => sum + r.ok, 0);
    const errors = results.reduce((sum, r) => sum + r.errors, 0);
    const errorSamples = results.flatMap((r) => r.errorSamples).slice(0, 10);
    const maxWorkerElapsedMs = Math.max(...results.map((r) => r.elapsedMs), wallElapsedMs);
    const rps = Number((okRequests / (maxWorkerElapsedMs / 1000)).toFixed(2));
    const p50Ms = percentileMsFromUs(allSorted, 0.5);
    const p95Ms = percentileMsFromUs(allSorted, 0.95);
    const p99Ms = percentileMsFromUs(allSorted, 0.99);
    const firstHalfP99Ms = percentileMsFromUs(firstSorted, 0.99);
    const secondHalfP99Ms = percentileMsFromUs(secondSorted, 0.99);
    const tailDriftRatio =
      firstHalfP99Ms > 0 ? Number((secondHalfP99Ms / firstHalfP99Ms).toFixed(4)) : 1;
    const walBytesPerReq =
      settledDelta > 0 ? Number((Number(walBytes) / settledDelta).toFixed(2)) : 0;

    let hotspotTrafficShare: number | undefined;
    if (spec.hotspotSkew && tenants.length >= 2) {
      const [hotRow] = await db<{ hot: string; total: string }[]>`
        SELECT
          count(*) FILTER (WHERE organization_id IN (${tenants[0]!.orgId}::uuid, ${tenants[1]!.orgId}::uuid))::bigint::text AS hot,
          count(*)::bigint::text AS total
        FROM public.usage_charges
      `;
      const tot = Number(hotRow?.total ?? "0");
      if (tot > 0) hotspotTrafficShare = Number((Number(hotRow?.hot ?? "0") / tot).toFixed(4));
    }

    let workerRollupRowsProcessed: number | undefined;
    let workerOrphanHoldsSwept: number | undefined;
    if (workerPort !== null) {
      const metricsText = await (await fetch(`http://127.0.0.1:${workerPort}/metrics`)).text();
      for (const line of metricsText.split("\n")) {
        if (line.startsWith("stg_worker_rollup_rows_processed_total ")) {
          workerRollupRowsProcessed = Number(line.split(" ")[1] ?? "0");
        } else if (line.startsWith("stg_worker_orphan_holds_swept_total ")) {
          workerOrphanHoldsSwept = Number(line.split(" ")[1] ?? "0");
        }
      }
    }

    await stopProcesses(procs);
    procs.length = 0;

    let rollupDriftAtoms: string | undefined;
    if (spec.startWorker) {
      await drainUsageDailyRollups(db, 25_000);
      const [rollupCheck] = await db<{ drift: string }[]>`
        SELECT abs(
          coalesce((SELECT sum(customer_cost_atoms)::bigint FROM public.usage_charges), 0) -
          coalesce((SELECT sum(customer_cost_atoms)::bigint FROM public.usage_daily_rollups), 0)
        )::text AS drift
      `;
      rollupDriftAtoms = rollupCheck?.drift ?? "0";
    }

    const report = await verifyConservationStrict(db, quotaGuard);
    const conservationSummary = formatConservationSummary(report);
    const conservationPass =
      report.ok && (rollupDriftAtoms === undefined || BigInt(rollupDriftAtoms) === 0n);

    const hotspotPass =
      !spec.hotspotSkew ||
      (hotspotTrafficShare !== undefined &&
        hotspotTrafficShare >= 0.24 &&
        hotspotTrafficShare <= 0.26);

    const th = spec.thresholds;
    const pass =
      errors === 0 &&
      duplicates === 0 &&
      settledDelta === okRequests &&
      hotspotPass &&
      (th.minRps === undefined || rps >= th.minRps) &&
      (th.maxP50Ms === undefined || p50Ms <= th.maxP50Ms) &&
      (th.maxP99Ms === undefined || p99Ms <= th.maxP99Ms) &&
      (th.maxWalBytesPerReq === undefined || walBytesPerReq <= th.maxWalBytesPerReq) &&
      (th.maxTailDriftRatio === undefined || tailDriftRatio <= th.maxTailDriftRatio) &&
      conservationPass;

    return {
      scenario: spec.label,
      gateway_nodes: spec.gatewayNodes,
      worker_enabled: spec.startWorker,
      redis_enabled: true,
      tenant_affinity: spec.gatewayNodes > 1,
      org_count: spec.orgCount,
      concurrency: spec.concurrency,
      duration_ms: spec.durationMs,
      upstream_delay_ms: spec.upstreamDelayMs,
      ok_requests: okRequests,
      settled_charges_delta: settledDelta,
      errors,
      duplicates,
      error_samples: errorSamples,
      elapsed_ms: Number(maxWorkerElapsedMs.toFixed(2)),
      rps,
      p50_ms: p50Ms,
      p95_ms: p95Ms,
      p99_ms: p99Ms,
      first_half_p99_ms: firstHalfP99Ms,
      second_half_p99_ms: secondHalfP99Ms,
      tail_drift_ratio: tailDriftRatio,
      wal_bytes: walBytes.toString(),
      wal_bytes_per_req: walBytesPerReq,
      ...(hotspotTrafficShare !== undefined ? { hotspot_traffic_share: hotspotTrafficShare } : {}),
      ...(workerRollupRowsProcessed !== undefined
        ? { worker_rollup_rows_processed: workerRollupRowsProcessed }
        : {}),
      ...(workerOrphanHoldsSwept !== undefined
        ? { worker_orphan_holds_swept: workerOrphanHoldsSwept }
        : {}),
      ...(rollupDriftAtoms !== undefined ? { rollup_drift_atoms: rollupDriftAtoms } : {}),
      conservation: conservationSummary,
      pass,
    };
  } finally {
    await stopProcesses(procs).catch(() => undefined);
    await quotaGuard.close().catch(() => undefined);
    await db.close({ timeout: 2 }).catch(() => undefined);
    await pg.dropDatabase(dbName).catch(() => undefined);
  }
}

async function main(): Promise<void> {
  const scenarios = parseScenarioList();
  resolveBuiltServiceLauncher("gateway");
  resolveBuiltServiceLauncher("worker");

  const tempDir = await mkdtemp(join(tmpdir(), "stg-v6-bench-"));
  let pg: IsolatedPgCluster | null = null;
  let redis: IsolatedRedis | null = null;

  try {
    pg = await startIsolatedPg17(tempDir);
    redis = await startIsolatedRedis(tempDir);

    const results: Record<string, LoadScenarioReport | C6Result> = {};
    for (const id of scenarios) {
      if (id === "c6") {
        const res = await runScenarioC6(pg, tempDir);
        results.C6 = res;
        process.stderr.write(`[C6] drop_sql=${res.detach_drop_sql_ms}ms pass=${res.pass}\n`);
      } else {
        const spec = LOAD_SPECS[id];
        const res = await runLoadScenario(pg, redis, tempDir, spec);
        results[spec.label] = res;
        process.stderr.write(
          `[${spec.label}] rps=${res.rps} p50=${res.p50_ms}ms p99=${res.p99_ms}ms wal=${res.wal_bytes_per_req}B/req drift=${res.tail_drift_ratio} err=${res.errors} pass=${res.pass}\n`,
        );
      }
    }

    const allPassed = Object.values(results).every((r) => r.pass);
    const output = {
      suite: "v6-bench-prod",
      bun_version: Bun.version,
      pg_durability: pg.durability,
      redis_enabled_all_load_scenarios: true,
      scenarios: results,
      all_passed: allPassed,
    };
    console.log(JSON.stringify(output, null, 2));
    if (!allPassed) {
      process.exitCode = 1;
    }
  } finally {
    await redis?.stop().catch(() => undefined);
    await pg?.stop().catch(() => undefined);
    await cleanupTempDir(tempDir);
  }
}

if (import.meta.main) {
  await main();
}
