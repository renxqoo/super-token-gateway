import { builtinAdapterVersionId } from "../tests/fixtures/provider-adapters.ts";
import { writeLocalInternalAuth } from "./local-internal-auth.ts";
import { spawn } from "node:child_process";
import { openSync, closeSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { Agent } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createDatabase } from "@gateway/ledger";
import {
  benchmarkConcurrency,
  benchmarkIngressEnvironment,
  buildPostRequest,
  collectProvenance,
  stageBenchmarkDistribution,
  createFastHttp1BenchClient,
  diffCheckpointerStats,
  postJsonKeepAlive,
  readCheckpointerStats,
  readProcessStats,
} from "./bench-http.ts";

const baseDbUrl = process.env.DATABASE_URL;
if (!baseDbUrl) throw new Error("DATABASE_URL is required");

const durationSec = Number(process.env.BENCH_SECONDS ?? 10);
const jsonConcurrency = benchmarkConcurrency(
  process.env.BENCH_JSON_CONCURRENCY,
  [128, 256, 512, 768, 1024],
);
const maxSockets = Math.max(2048, ...jsonConcurrency);
const profileDir = process.env.BENCH_CPU_PROFILE_DIR;
const ingressEnv = benchmarkIngressEnvironment();
const upstreamDelayMs = Number(process.env.BENCH_UPSTREAM_DELAY_MS ?? 0);
const maxInFlight = Number(process.env.BENCH_MAX_IN_FLIGHT ?? Math.max(4000, ...jsonConcurrency));
const accessLog = process.env.BENCH_ACCESS_LOG === "1" || process.env.BENCH_ACCESS_LOG === "true";
const gwLogPath = process.env.BENCH_GW_LOG;
const upstreamTls =
  process.env.BENCH_UPSTREAM_TLS === "1" || process.env.BENCH_UPSTREAM_TLS === "true";
const useFastClient = process.env.BENCH_FAST_CLIENT !== "0";
const billingAccountCount = Number(process.env.BENCH_BILLING_ACCOUNTS ?? 32);
const upstreamProvider = process.env.BENCH_UPSTREAM_PROVIDER ?? "openai";
if (!["openai", "anthropic", "gemini"].includes(upstreamProvider)) {
  throw new Error("BENCH_UPSTREAM_PROVIDER must be openai, anthropic, or gemini");
}

async function findFreePort(): Promise<number> {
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

async function waitForJson(url: string): Promise<Record<string, unknown>> {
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

function runSync(cwd: string, args: string[], env: Record<string, string>): Promise<void> {
  return new Promise((done, fail) => {
    const proc = spawn(process.execPath, args, { cwd, env, stdio: "inherit" });
    proc.on("exit", (code) => {
      if (code === 0) done();
      else fail(new Error(`Exited ${code}: ${args.join(" ")}`));
    });
  });
}

async function generateLocalTlsCert(dir: string): Promise<{ keyFile: string; certFile: string }> {
  const keyFile = join(dir, "mock-tls.key");
  const certFile = join(dir, "mock-tls.crt");
  const proc = Bun.spawn(
    [
      "openssl",
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      keyFile,
      "-out",
      certFile,
      "-subj",
      "/CN=localhost",
      "-addext",
      "subjectAltName=DNS:localhost,IP:127.0.0.1",
      "-days",
      "1",
    ],
    { stdout: "ignore", stderr: "pipe" },
  );
  const stderr = await new Response(proc.stderr).text();
  if ((await proc.exited) !== 0) {
    throw new Error(`Failed to generate local TLS cert: ${stderr}`);
  }
  return { keyFile, certFile };
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p));
  return Number(sorted[idx]!.toFixed(2));
}

const tempDir = await mkdtemp(join(tmpdir(), "stg-bench-single-"));
const distSrc = resolve(process.env.BENCH_DIST_DIR ?? "dist");
const dbName = `gateway_v4_bsingle_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
const adminUrl = new URL(baseDbUrl);
adminUrl.pathname = "/postgres";
const targetUrl = new URL(baseDbUrl);
targetUrl.pathname = `/${dbName}`;

const adminDb = createDatabase(adminUrl.toString(), 2);
const procs: ReturnType<typeof spawn>[] = [];
const agent = new Agent({ keepAlive: true, maxSockets, maxFreeSockets: maxSockets });
let fastClient: ReturnType<typeof createFastHttp1BenchClient> | undefined;
let gwLogFd: number | undefined;

try {
  const manifestDigest = await stageBenchmarkDistribution(distSrc, tempDir);
  await adminDb.unsafe(`CREATE DATABASE ${dbName}`);

  const tlsCert = upstreamTls ? await generateLocalTlsCert(tempDir) : null;
  const [mockPort1, mockPort2, gwPort, intPort] = await Promise.all([
    findFreePort(),
    findFreePort(),
    findFreePort(),
    findFreePort(),
  ]);

  const operatorToken = crypto.randomUUID() + crypto.randomUUID();
  const internalAuthFile = join(tempDir, "internal-auth.json");
  await writeLocalInternalAuth(internalAuthFile, operatorToken);
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    BUN_CONFIG_MAX_HTTP_REQUESTS: String(Math.max(4096, maxInFlight)),
    DATABASE_URL: targetUrl.toString(),
    KEY_PEPPER: "bsingle-pepper-0123456789abcdef01",
    ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    INTERNAL_AUTH_FILE: internalAuthFile,
    ALLOW_PRIVATE_UPSTREAMS: "true",
    ACCESS_LOG: accessLog ? "true" : "false",
    SNAPSHOT_POLL_MS: "0",
    MAX_IN_FLIGHT: String(maxInFlight),
    DB_MAX_CONNECTIONS: process.env.BENCH_DB_MAX_CONNECTIONS ?? "32",
    ...ingressEnv,
    MICRO_BATCH_WINDOW_MS: process.env.BENCH_BATCH_WINDOW_MS ?? "2",
    MICRO_BATCH_MAX_SIZE: process.env.BENCH_BATCH_MAX_SIZE ?? "512",
    GATEWAY_HOST: "127.0.0.1",
    GATEWAY_PORT: String(gwPort),
    INTERNAL_HOST: "127.0.0.1",
    INTERNAL_PORT: String(intPort),
    MOCK_HOST: "127.0.0.1",
    MOCK_PORT: String(mockPort1),
    MOCK_CONTROL_TOKEN: "bsingle-mock-ctrl",
    ...(tlsCert ? { NODE_EXTRA_CA_CERTS: tlsCert.certFile } : {}),
  };

  await runSync(tempDir, ["dist/tools/migrate.js"], env);

  const mockEnvBase = {
    ...env,
    ...(tlsCert
      ? { MOCK_TLS_KEY_FILE: tlsCert.keyFile, MOCK_TLS_CERT_FILE: tlsCert.certFile }
      : {}),
  };
  const mockProc1 = spawn(process.execPath, ["dist/mock-providers/main.js"], {
    cwd: tempDir,
    env: { ...mockEnvBase, MOCK_PORT: String(mockPort1) },
    stdio: "ignore",
  });
  const mockProc2 = spawn(process.execPath, ["dist/mock-providers/main.js"], {
    cwd: tempDir,
    env: { ...mockEnvBase, MOCK_PORT: String(mockPort2) },
    stdio: "ignore",
  });
  const profileFlags = profileDir
    ? ["--cpu-prof-md", `--cpu-prof-dir=${profileDir}`, "--cpu-prof-name=gateway"]
    : [];
  if (gwLogPath) gwLogFd = openSync(gwLogPath, "w");
  const gwProc = spawn(
    process.execPath,
    [...profileFlags, "dist/gateway/main.js", "--mode=gateway"],
    {
      cwd: tempDir,
      env,
      stdio: gwLogFd !== undefined ? ["ignore", gwLogFd, "ignore"] : "ignore",
    },
  );
  procs.push(mockProc1, mockProc2, gwProc);

  const mockScheme = tlsCert ? "https" : "http";
  const mockHost = tlsCert ? "localhost" : "127.0.0.1";
  const fetchMock = async (port: number, path: string, init?: RequestInit) => {
    const url = `${mockScheme}://${mockHost}:${port}${path}`;
    const opts = tlsCert ? ({ ...init, tls: { rejectUnauthorized: false } } as RequestInit) : init;
    return fetch(url, opts);
  };
  const waitForMock = async (port: number) => {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      try {
        const res = await fetchMock(port, "/healthz");
        if (res.ok) return;
      } catch {
        void 0;
      }
      await Bun.sleep(100);
    }
    throw new Error(`Timed out waiting for mock on port ${port}`);
  };

  await Promise.all([
    waitForMock(mockPort1),
    waitForMock(mockPort2),
    waitForJson(`http://127.0.0.1:${gwPort}/readyz`),
  ]);

  if (upstreamDelayMs > 0) {
    for (const port of [mockPort1, mockPort2]) {
      const res = await fetchMock(port, "/__control/scenarios", {
        method: "POST",
        headers: {
          authorization: `Bearer ${env.MOCK_CONTROL_TOKEN}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ model: "bsingle-up", scenario: { headerDelayMs: upstreamDelayMs } }),
      });
      if (!res.ok) throw new Error(`Could not set upstream delay on mock ${port}`);
    }
  }

  const adminHeaders = {
    authorization: `Bearer ${operatorToken}`,
    "content-type": "application/json",
  };
  const callInternal = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`http://127.0.0.1:${intPort}${path}`, {
      method,
      headers: adminHeaders,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    if (!res.ok) throw new Error(`Internal ${path} failed: ${res.status} ${await res.text()}`);
    return (await res.json()) as Record<string, unknown>;
  };

  const acc = await callInternal("PUT", "/internal/v1/upstream-accounts", { name: "bsingle-acc" });
  await callInternal("POST", `/internal/v1/upstream-accounts/${acc.id}/recharges`, {
    currency: "USD",
    external_ref: "bsingle-sup-1",
    amount_atoms: "100000000000000",
  });
  async function provisionChannel(name: string, port: number, apiKey: string) {
    const config = {
      account_id: acc.id,
      name,
      adapter_version_id: builtinAdapterVersionId(upstreamProvider),
      base_url: `${mockScheme}://${mockHost}:${port}/${upstreamProvider}`,
      rpm: 10_000_000,
      concurrency: Math.max(10_000, maxInFlight),
    };
    const { id } = await callInternal("PUT", "/internal/v1/channels", {
      ...config,
      api_key: apiKey,
    });
    const probe = await callInternal("POST", `/internal/v1/channels/${id}/probe`, {
      mode: "models",
      verify_connection: true,
    });
    if (!probe.verified_connection_revision) {
      throw new Error(`Benchmark channel ${name} failed verification (HTTP ${probe.http_status})`);
    }
    return callInternal("PUT", "/internal/v1/channels", {
      ...config,
      id,
      state: "ACTIVE",
      expected_connection_revision: probe.verified_connection_revision,
    });
  }
  const ch1 = await provisionChannel("bsingle-ch-1", mockPort1, "sk-bsingle-1");
  const ch2 = await provisionChannel("bsingle-ch-2", mockPort2, "sk-bsingle-2");
  await callInternal("PUT", "/internal/v1/models", {
    name: "bsingle-gpt",
    operations: ["chat"],
    routing_strategy: "ROUND_ROBIN",
    max_output_tokens: 64,
  });
  const custPrice = await callInternal("POST", "/internal/v1/prices", {
    side: "CUSTOMER",
    currency: "USD",
    rates: {
      input_tokens: { numerator: "10", denominator: "1" },
      cached_input_tokens: { numerator: "5", denominator: "1" },
      output_tokens: { numerator: "20", denominator: "1" },
    },
    ceilings: { input_tokens: "1000", cached_input_tokens: "1000", output_tokens: "64" },
  });
  const supPrice = await callInternal("POST", "/internal/v1/prices", {
    side: "SUPPLIER",
    currency: "USD",
    rates: {
      input_tokens: { numerator: "2", denominator: "1" },
      cached_input_tokens: { numerator: "1", denominator: "1" },
      output_tokens: { numerator: "4", denominator: "1" },
    },
    ceilings: { input_tokens: "1000", cached_input_tokens: "1000", output_tokens: "64" },
  });
  await callInternal("PUT", "/internal/v1/routes", {
    model_name: "bsingle-gpt",
    channel_id: ch1.id,
    upstream_model: "bsingle-up",
    operation_allowlist: ["chat"],
    billing_price_id: custPrice.id,
    cost_version_id: supPrice.id,
  });
  await callInternal("PUT", "/internal/v1/routes", {
    model_name: "bsingle-gpt",
    channel_id: ch2.id,
    upstream_model: "bsingle-up",
    operation_allowlist: ["chat"],
    billing_price_id: custPrice.id,
    cost_version_id: supPrice.id,
  });

  const keys: string[] = [];
  for (let i = 0; i < billingAccountCount; i++) {
    const p = await callInternal("PUT", "/internal/v1/billing-accounts", {
      name: `bsingle-p-${i}`,
      currency: "USD",
      rpm: 10_000_000,
      tpm: 1_000_000_000,
      concurrency: Math.max(5000, maxInFlight),
    });
    const k = await callInternal("PUT", "/internal/v1/api-keys", {
      billing_account_id: p.id,
      name: `k-${i}`,
    });
    await callInternal("POST", `/internal/v1/wallets/${p.id}/credits`, {
      currency: "USD",
      external_ref: `bsingle-c-${i}`,
      amount_atoms: "1000000000000",
      kind: "CASH",
    });
    keys.push(String(k.key));
  }

  const db = createDatabase(targetUrl.toString(), 4);
  const walLsnBytes = async (): Promise<bigint> => {
    const rows =
      await db`SELECT pg_wal_lsn_diff(pg_current_wal_lsn(), '0/0')::bigint::text AS bytes`;
    return BigInt(String(rows[0]!.bytes));
  };

  const jsonPayload = Buffer.from(
    JSON.stringify({
      model: "bsingle-gpt",
      stream: false,
      messages: [{ role: "user", content: "hi" }],
      max_tokens: 32,
    }),
  );
  const ssePayload = Buffer.from(
    JSON.stringify({
      model: "bsingle-gpt",
      stream: true,
      messages: [{ role: "user", content: "hi" }],
      max_tokens: 32,
    }),
  );

  const gwTarget = { host: "127.0.0.1", port: gwPort };
  if (useFastClient) {
    fastClient = createFastHttp1BenchClient([gwTarget], maxSockets);
  }
  const rawJsonByKey = new Map(keys.map((k) => [k, buildPostRequest(gwTarget, k, jsonPayload)]));
  const rawSseByKey = new Map(keys.map((k) => [k, buildPostRequest(gwTarget, k, ssePayload)]));

  async function runPhase(
    label: string,
    keyPool: string[],
    concurrency: number,
    seconds: number,
    stream: boolean,
  ) {
    let completed = 0;
    let errors = 0;
    const sampleErrors: string[] = [];
    const latencies: number[] = [];
    const payload = stream ? ssePayload : jsonPayload;
    const rawPool = stream
      ? keyPool.map((k) => rawSseByKey.get(k)!)
      : keyPool.map((k) => rawJsonByKey.get(k)!);
    const walBefore = await walLsnBytes();
    const started = performance.now();
    const stopAt = started + seconds * 1000;
    let cursor = 0;

    async function worker(workerIdx: number) {
      const rampDelay = Math.floor(workerIdx / 48) * 15;
      if (rampDelay > 0) await Bun.sleep(rampDelay);
      while (performance.now() < stopAt) {
        const idx = cursor++;
        const t0 = performance.now();
        const res = fastClient
          ? await fastClient.sendRaw(0, rawPool[idx % rawPool.length]!, stream)
          : await postJsonKeepAlive(agent, gwPort, keyPool[idx % keyPool.length]!, payload, stream);
        if (res.ok) completed++;
        else {
          errors++;
          if (sampleErrors.length < 5) {
            sampleErrors.push(`status=${res.status} ${res.errText ?? ""}`);
          }
        }
        latencies.push(performance.now() - t0);
      }
    }

    await Promise.all(Array.from({ length: concurrency }, (_, i) => worker(i)));
    const elapsedSec = (performance.now() - started) / 1000;
    const walAfter = await walLsnBytes();
    const procStats = await readProcessStats({
      gw: gwProc.pid!,
      mock1: mockProc1.pid!,
      client: process.pid,
    });
    latencies.sort((a, b) => a - b);
    return {
      phase: label,
      concurrency,
      completed,
      errors,
      ...(sampleErrors.length > 0 ? { sample_errors: sampleErrors } : {}),
      elapsed_sec: Number(elapsedSec.toFixed(3)),
      rps: Number((completed / elapsedSec).toFixed(1)),
      p50_ms: percentile(latencies, 0.5),
      p95_ms: percentile(latencies, 0.95),
      p99_ms: percentile(latencies, 0.99),
      wal_bytes_per_req: completed > 0 ? Number((walAfter - walBefore) / BigInt(completed)) : 0,
      gw_rss_mb: procStats.gw!.rssMb,
      gw_cpu_pct: procStats.gw!.cpuPct,
      mock1_cpu_pct: procStats.mock1!.cpuPct,
      client_cpu_pct: procStats.client!.cpuPct,
    };
  }

  const waits = new Map<string, number>();
  let waitSampleInFlight: Promise<void> | undefined;
  const waitTimer = process.env.BENCH_PG_WAITS
    ? setInterval(() => {
        if (waitSampleInFlight) return;
        waitSampleInFlight = db`
      SELECT COALESCE(wait_event_type || ':' || wait_event, 'running') AS wait,
        CASE WHEN lower(query) LIKE '%active_wallet_leases as materialized%' OR lower(query) LIKE '%acquire_leased_holds%' THEN 'hold fence'
             WHEN lower(query) LIKE '%for no key update%' THEN 'settlement locks'
             WHEN lower(query) LIKE '%with%' THEN 'batch statement'
             ELSE substr(query, 1, 36) END AS statement,
        count(*)::int AS n
      FROM pg_stat_activity
      WHERE datname = current_database() AND pid <> pg_backend_pid() AND state = 'active'
      GROUP BY 1, 2
    `
          .then((rows) => {
            for (const row of rows) {
              const key = `${row.wait} ${row.statement.trim()}`;
              waits.set(key, (waits.get(key) ?? 0) + row.n);
            }
          })
          .catch(() => undefined)
          .finally(() => {
            waitSampleInFlight = undefined;
          });
      }, 53)
    : undefined;

  try {
    const provenance = await collectProvenance(db, manifestDigest);
    const ckptBefore = await readCheckpointerStats(db);
    const warmup = await runPhase("warmup", keys, Math.min(128, ...jsonConcurrency), 2, false);

    const results: Awaited<ReturnType<typeof runPhase>>[] = [];
    for (const concurrency of jsonConcurrency) {
      results.push(
        await runPhase(
          `1node_json_${concurrency}c_${durationSec}s`,
          keys,
          concurrency,
          durationSec,
          false,
        ),
      );
    }
    if (!process.env.BENCH_JSON_CONCURRENCY) {
      results.push(await runPhase(`1node_sse_512c_${durationSec}s`, keys, 512, durationSec, true));
      results.push(
        await runPhase(
          `1node_hot_wallet_512c_${durationSec}s`,
          [keys[0]!],
          512,
          durationSec,
          false,
        ),
      );
    }

    const idleStarted = performance.now();
    const leaseDrainBudgetMs = 5_000;
    await Bun.sleep(600);
    const metricsTxt = await (await fetch(`http://127.0.0.1:${gwPort}/metrics`)).text();
    const inFlight = Number(/gateway_in_flight (\d+)/.exec(metricsTxt)?.[1] ?? -1);
    const [charges] = await db`SELECT count(*) AS total, count(DISTINCT request_id) AS unique,
        count(*) FILTER (WHERE outcome = 'SETTLED') AS settled
      FROM public.billing_charges`;
    const totalCharges = Number(charges!.total);
    const totalSettledCharges = Number(charges!.settled);
    async function countActiveLeases() {
      const [row] = await db<{ n: number }[]>`
          SELECT (
            (SELECT count(*) FROM public.wallet_leases WHERE state = 'ACTIVE') +
            (SELECT count(*) FROM public.supplier_leases WHERE state = 'ACTIVE')
          )::int AS n
        `;
      return row!.n;
    }
    const firstLeaseProbe = await countActiveLeases();
    let activeLeases = firstLeaseProbe;
    while (activeLeases > 0 && performance.now() - idleStarted < leaseDrainBudgetMs) {
      await Bun.sleep(100);
      activeLeases = await countActiveLeases();
    }
    const idleElapsedMs = Number((performance.now() - idleStarted).toFixed(2));
    const ckptAfter = await readCheckpointerStats(db);
    const pgSettings = await db`
      SELECT name, setting FROM pg_settings
      WHERE name IN ('fsync', 'synchronous_commit', 'full_page_writes')
      ORDER BY name
    `;
    const audit = await callInternal("GET", "/internal/v1/audit/conservation");

    const allPhases = [warmup, ...results];
    const successfulResponses = allPhases.reduce((count, phase) => count + phase.completed, 0);
    const totalErrors = allPhases.reduce((count, phase) => count + phase.errors, 0);
    console.log(
      JSON.stringify(
        {
          bun_version: Bun.version,
          provenance,
          pg_checkpointer_delta: diffCheckpointerStats(ckptBefore, ckptAfter),
          topology: `1x standalone dist/gateway + 2x standalone dist/mock-providers (ROUND_ROBIN, ${mockScheme.toUpperCase()}) + ${useFastClient ? "Bun native HTTP/1.1" : "node:http"} keep-alive client (maxSockets=${maxSockets}) + PG 17`,
          options: {
            billingAccounts: billingAccountCount,
            max_in_flight: maxInFlight,
            upstream_delay_ms: upstreamDelayMs,
            access_log: accessLog,
            upstream_tls: upstreamTls,
            db_max_connections: Number(env.DB_MAX_CONNECTIONS),
            ingress: ingressEnv,
          },
          micro_batch: {
            window_ms: Number(env.MICRO_BATCH_WINDOW_MS),
            max_size: Number(env.MICRO_BATCH_MAX_SIZE),
          },
          pg_durability: Object.fromEntries(
            pgSettings.map((r: Record<string, unknown>) => [String(r.name), String(r.setting)]),
          ),
          ...(waitTimer
            ? { pg_active_samples: Object.fromEntries([...waits].sort((a, b) => b[1] - a[1])) }
            : {}),
          successful_responses: successfulResponses,
          total_errors: totalErrors,
          total_settled_charges: totalSettledCharges,
          duplicate_request_charges: totalCharges - Number(charges!.unique),
          active_leases_after_idle: activeLeases,
          lease_drain: {
            active_at_first_probe: firstLeaseProbe,
            elapsed_ms: idleElapsedMs,
            budget_ms: leaseDrainBudgetMs,
          },
          results,
          post_drain_in_flight: inFlight,
          conservation: audit,
        },
        null,
        2,
      ),
    );
    if (
      totalErrors !== 0 ||
      totalSettledCharges !== successfulResponses ||
      totalSettledCharges !== totalCharges ||
      totalCharges !== Number(charges!.unique) ||
      !audit.ok ||
      audit.open_holds !== 0 ||
      audit.unknown_holds !== 0 ||
      inFlight !== 0 ||
      activeLeases !== 0
    ) {
      throw new Error("Single-node benchmark invariant check failed");
    }
  } finally {
    clearInterval(waitTimer);
    await waitSampleInFlight;
    await db.close();
  }
} finally {
  fastClient?.close();
  agent.destroy();
  const running = procs.filter((p) => p.pid && p.exitCode === null && p.signalCode === null);
  const exits = Promise.all(
    running.map((p) => new Promise<void>((r) => p.once("exit", () => r()))),
  );
  for (const p of running) {
    try {
      p.kill("SIGTERM");
    } catch {
      void 0;
    }
  }
  await Promise.race([exits, Bun.sleep(5_000)]);
  for (const p of running) {
    if (p.exitCode === null && p.signalCode === null) {
      try {
        p.kill("SIGKILL");
      } catch {
        void 0;
      }
    }
  }
  await exits;
  if (gwLogFd !== undefined) {
    try {
      closeSync(gwLogFd);
    } catch {
      void 0;
    }
  }
  await adminDb
    .unsafe(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${dbName}' AND pid <> pg_backend_pid()`,
    )
    .catch(() => undefined);
  await adminDb.unsafe(`DROP DATABASE IF EXISTS ${dbName}`).catch(() => undefined);
  await adminDb.close().catch(() => undefined);
  await rm(tempDir, { recursive: true, force: true });
}
