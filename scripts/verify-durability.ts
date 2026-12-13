import { builtinAdapterVersionId } from "../tests/fixtures/provider-adapters.ts";
import { writeLocalInternalAuth } from "./local-internal-auth.ts";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { createDatabase, createLedgerEngine } from "@gateway/ledger";
import { verifyCommittedReplay } from "./durability-idempotency.ts";

const baseDbUrl = process.env.DATABASE_URL;
if (!baseDbUrl) throw new Error("DATABASE_URL is required");

const pgToolsDir =
  process.env.PG_TOOLS_DIRECTORY ??
  new URL("../.local/toolchain/pg17/bin", import.meta.url).pathname;

const interruption = new AbortController();
const stop = (exitCode: number) => {
  if (interruption.signal.aborted) return;
  process.exitCode = exitCode;
  interruption.abort(new Error("Durability verification interrupted"));
};
const interrupt = () => stop(130);
const terminate = () => stop(143);
process.on("SIGINT", interrupt);
process.on("SIGTERM", terminate);

function drillFetch(url: string, init?: RequestInit) {
  const signal = init?.signal
    ? AbortSignal.any([interruption.signal, init.signal])
    : interruption.signal;
  return fetch(url, { ...init, signal });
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
    interruption.signal.throwIfAborted();
    try {
      const res = await drillFetch(url);
      if (res.ok) return (await res.json()) as Record<string, unknown>;
    } catch {
      void 0;
    }
    await Bun.sleep(100);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function runCommand(
  command: string,
  args: string[],
  options?: { cwd: string; env: Record<string, string> },
): Promise<void> {
  interruption.signal.throwIfAborted();
  const proc = Bun.spawn([command, ...args], {
    ...options,
    stdout: "inherit",
    stderr: "inherit",
    signal: interruption.signal,
  });
  const code = await proc.exited;
  interruption.signal.throwIfAborted();
  if (code !== 0) throw new Error(`${basename(command)} exited with code ${code}`);
}

async function stopChild(child: ReturnType<typeof spawn>) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit");
  const force = setTimeout(() => child.kill("SIGKILL"), 2000);
  try {
    child.kill("SIGTERM");
    await exited;
  } finally {
    clearTimeout(force);
  }
}

const tempDir = await mkdtemp(join(tmpdir(), "stg-durability-"));
const dbName = `gateway_v4_dur_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
const restoredDbName = `${dbName}_restored`;
const adminUrl = new URL(baseDbUrl);
adminUrl.pathname = "/postgres";
const targetUrl = new URL(baseDbUrl);
targetUrl.pathname = `/${dbName}`;
const restoredUrl = new URL(baseDbUrl);
restoredUrl.pathname = `/${restoredDbName}`;

const adminDb = createDatabase(adminUrl.toString(), 2);
const procs: ReturnType<typeof spawn>[] = [];

try {
  await cp(resolve("dist"), join(tempDir, "dist"), { recursive: true });
  interruption.signal.throwIfAborted();
  await adminDb.unsafe(`CREATE DATABASE ${dbName}`);
  interruption.signal.throwIfAborted();
  await adminDb.unsafe(`CREATE DATABASE ${restoredDbName}`);

  const [mockPort, gwPort, internalPort, workerPort] = await Promise.all([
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
    DATABASE_URL: targetUrl.toString(),
    KEY_PEPPER: "durability-pepper-0123456789abcde",
    ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    INTERNAL_AUTH_FILE: internalAuthFile,
    ALLOW_PRIVATE_UPSTREAMS: "true",
    ACCESS_LOG: "false",
    HOLD_TTL_MS: "1500",
    ATTEMPT_TIMEOUT_MS: "5000",
    UNARY_CLIENT_ABORT_GRACE_MS: "0",
    WORKER_SWEEP_MS: "300",
    GATEWAY_HOST: "127.0.0.1",
    GATEWAY_PORT: String(gwPort),
    INTERNAL_HOST: "127.0.0.1",
    INTERNAL_PORT: String(internalPort),
    MOCK_HOST: "127.0.0.1",
    MOCK_PORT: String(mockPort),
    MOCK_CONTROL_TOKEN: "dur-mock-ctrl",
    WORKER_HEALTH_HOST: "127.0.0.1",
    WORKER_HEALTH_PORT: String(workerPort),
  };

  await runCommand(process.execPath, ["dist/tools/migrate.js"], { cwd: tempDir, env });

  const mockProc = spawn(process.execPath, ["dist/mock-providers/main.js"], {
    cwd: tempDir,
    env,
    stdio: "ignore",
  });
  const workerProc = spawn(process.execPath, ["dist/worker/main.js"], {
    cwd: tempDir,
    env,
    stdio: "ignore",
  });
  const startGateway = () => {
    interruption.signal.throwIfAborted();
    const processHandle = spawn(process.execPath, ["dist/gateway/main.js", "--mode=gateway"], {
      cwd: tempDir,
      env,
      stdio: "ignore",
    });
    procs.push(processHandle);
    return processHandle;
  };
  procs.push(mockProc, workerProc);
  let gwProc = startGateway();

  await Promise.all([
    waitForJson(`http://127.0.0.1:${mockPort}/healthz`),
    waitForJson(`http://127.0.0.1:${gwPort}/readyz`),
    waitForJson(`http://127.0.0.1:${workerPort}/readyz`),
  ]);

  const adminHeaders = {
    authorization: `Bearer ${operatorToken}`,
    "content-type": "application/json",
  };
  const callInternal = async (method: string, path: string, body?: unknown) => {
    const res = await drillFetch(`http://127.0.0.1:${internalPort}${path}`, {
      method,
      headers: adminHeaders,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    if (!res.ok) throw new Error(`Internal ${path} failed: ${res.status} ${await res.text()}`);
    return (await res.json()) as Record<string, unknown>;
  };

  const billingAccount = await callInternal("PUT", "/internal/v1/billing-accounts", {
    name: "dur-proj",
    currency: "USD",
  });
  const key = await callInternal("PUT", "/internal/v1/api-keys", {
    billing_account_id: billingAccount.id,
    name: "dur-key",
  });
  await callInternal("POST", `/internal/v1/wallets/${billingAccount.id}/credits`, {
    currency: "USD",
    external_ref: "dur-credit-1",
    amount_atoms: "100000000",
    kind: "CASH",
  });
  const acc = await callInternal("PUT", "/internal/v1/upstream-accounts", { name: "dur-acc" });
  await callInternal("POST", `/internal/v1/upstream-accounts/${acc.id}/recharges`, {
    currency: "USD",
    external_ref: "dur-sup-1",
    amount_atoms: "100000000",
  });
  const channelConfig = {
    account_id: acc.id,
    name: "dur-ch",
    adapter_version_id: builtinAdapterVersionId("openai"),
    base_url: `http://127.0.0.1:${mockPort}/openai`,
    api_key: "sk-dur",
  };
  const ch = await callInternal("PUT", "/internal/v1/channels", channelConfig);
  const verified = await callInternal("POST", `/internal/v1/channels/${ch.id}/probe`, {
    mode: "models",
    verify_connection: true,
  });
  if (!verified.verified_connection_revision)
    throw new Error("Artifact channel verification failed");
  const { api_key: _key, ...savedChannel } = channelConfig;
  await callInternal("PUT", "/internal/v1/channels", {
    ...savedChannel,
    id: ch.id,
    state: "ACTIVE",
    expected_connection_revision: verified.verified_connection_revision,
  });
  await callInternal("PUT", "/internal/v1/models", {
    name: "dur-gpt",
    operations: ["chat"],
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
    model_name: "dur-gpt",
    channel_id: ch.id,
    upstream_model: "dur-slow",
    operation_allowlist: ["chat"],
    billing_price_id: custPrice.id,
    cost_version_id: supPrice.id,
  });

  await drillFetch(`http://127.0.0.1:${mockPort}/__control/scenarios`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${env.MOCK_CONTROL_TOKEN}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ model: "dur-slow", scenario: { headerDelayMs: 6000 } }),
  });

  const IN_FLIGHT = 16;
  const inflightPromises = Array.from({ length: IN_FLIGHT }, () =>
    drillFetch(`http://127.0.0.1:${gwPort}/v1/chat/completions`, {
      method: "POST",
      headers: { authorization: `Bearer ${key.key}`, "content-type": "application/json" },
      body: JSON.stringify({
        model: "dur-gpt",
        messages: [{ role: "user", content: "crash recovery" }],
        max_tokens: 32,
      }),
    }).catch(() => null),
  );

  const checkDb = createDatabase(targetUrl.toString(), 4);
  try {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      interruption.signal.throwIfAborted();
      const rows =
        await checkDb`SELECT count(*)::int AS n FROM public.billing_holds WHERE state = 'HELD'`;
      if (Number(rows[0]!.n) === IN_FLIGHT) break;
      await Bun.sleep(50);
    }
    const heldCount = Number(
      (await checkDb`SELECT count(*)::int AS n FROM public.billing_holds WHERE state = 'HELD'`)[0]!
        .n,
    );
    if (heldCount !== IN_FLIGHT) {
      throw new Error(`Expected ${IN_FLIGHT} active HELD holds before SIGKILL, got ${heldCount}`);
    }

    gwProc.kill("SIGKILL");
    await Promise.allSettled(inflightPromises);

    const sweepDeadline = Date.now() + 45_000;
    while (Date.now() < sweepDeadline) {
      interruption.signal.throwIfAborted();
      const [hRows, lRows] = await Promise.all([
        checkDb`SELECT count(*)::int AS n FROM public.billing_holds WHERE state = 'UNKNOWN'`,
        checkDb`
          SELECT (
            (SELECT count(*) FROM public.wallet_leases WHERE state = 'ACTIVE') +
            (SELECT count(*) FROM public.supplier_leases WHERE state = 'ACTIVE')
          )::int AS n
        `,
      ]);
      if (Number(hRows[0]!.n) === IN_FLIGHT && Number(lRows[0]!.n) === 0) break;
      await Bun.sleep(100);
    }
    const unknownCount = Number(
      (
        await checkDb`SELECT count(*)::int AS n FROM public.billing_holds WHERE state = 'UNKNOWN'`
      )[0]!.n,
    );
    if (unknownCount !== IN_FLIGHT) {
      throw new Error(
        `Worker failed to sweep all ${IN_FLIGHT} holds to UNKNOWN; got ${unknownCount}`,
      );
    }

    gwProc = startGateway();
    await waitForJson(`http://127.0.0.1:${gwPort}/readyz`);

    const unknownHolds = await callInternal("GET", "/internal/v1/holds?state=UNKNOWN&limit=100");
    const items = unknownHolds.items as { requestId: string }[];
    if (items.length !== IN_FLIGHT) {
      throw new Error(`Expected ${IN_FLIGHT} UNKNOWN holds via API, got ${items.length}`);
    }

    const resolutions = items
      .sort((a, b) => a.requestId.localeCompare(b.requestId))
      .map(({ requestId }, index) => {
        const settle = index % 2 === 1;
        const input = index + 1;
        const output = 2;
        const supplier = settle ? input : 0;
        const customer = settle ? input * 10 + output * 20 : 0;
        const body = settle
          ? {
              action: "SETTLE",
              billing_price_id: custPrice.id,
              usage: {
                input_tokens: String(input),
                cached_input_tokens: "0",
                output_tokens: String(output),
              },
              supplier_cost_atoms: String(supplier),
              reason: "sigkill_verified_billed",
            }
          : { action: "RELEASE", reason: "sigkill_verified_unbilled" };
        return { requestId, body, customer, supplier, state: settle ? "SETTLED" : "RELEASED" };
      });
    for (const item of [...resolutions, ...resolutions.toReversed()]) {
      const path = `/internal/v1/requests/${item.requestId}`;
      await callInternal("POST", `${path}/resolve`, item.body);
      if (item.state === "RELEASED") {
        const [hold] =
          await checkDb`SELECT supplier_holds->0->>'attempt_id' AS attempt_id FROM public.billing_holds WHERE request_id=${item.requestId}`;
        if (!hold?.attempt_id) throw new Error("Missing recovered supplier identity");
        await callInternal("POST", `${path}/attempts/${hold.attempt_id}/resolve`, {
          action: "RELEASE",
          evidence_ref: `unbilled-${item.requestId}`,
          reason: "simulated provider confirmed nonexecution",
        });
      }
    }
    async function verifyRecoveredRequests(db: ReturnType<typeof createDatabase>) {
      for (const { requestId, customer, supplier, state } of resolutions) {
        const [row] = await db`SELECT h.state, h.supplier_holds->0->>'state' AS supplier_state,
          h.delivery_review->>'decision' AS decision, coalesce(c.customer_atoms,0)::text AS customer,
          coalesce(c.supplier_cost_atoms,0)::text AS supplier FROM public.billing_holds h
          LEFT JOIN public.billing_charges c ON c.request_id=h.request_id WHERE h.request_id=${requestId}::uuid`;
        if (
          row?.state !== state ||
          row.supplier_state !== state ||
          row.decision !== (state === "SETTLED" ? "SETTLE" : "RELEASE") ||
          row.customer !== String(customer) ||
          row.supplier !== String(supplier)
        )
          throw new Error(`Recovered amounts differ for ${requestId}: ${JSON.stringify(row)}`);
      }
    }
    await verifyRecoveredRequests(checkDb);

    const committedModel = "dur-commit-replay";
    await callInternal("PUT", "/internal/v1/models", {
      name: committedModel,
      operations: ["chat"],
      max_output_tokens: 64,
    });
    await callInternal("PUT", "/internal/v1/routes", {
      model_name: committedModel,
      channel_id: ch.id,
      upstream_model: committedModel,
      operation_allowlist: ["chat"],
      billing_price_id: custPrice.id,
      cost_version_id: supPrice.id,
    });
    await verifyCommittedReplay({
      db: checkDb,
      chatUrl: `http://127.0.0.1:${gwPort}/v1/chat/completions`,
      billingAccountId: String(billingAccount.id),
      key: String(key.key),
      model: committedModel,
      async restartGateway() {
        const exited = once(gwProc, "exit", { signal: AbortSignal.timeout(5000) });
        gwProc.kill("SIGKILL");
        const [, signal] = await exited;
        if (signal !== "SIGKILL") throw new Error("Gateway did not exit via SIGKILL");
        gwProc = startGateway();
        await waitForJson(`http://127.0.0.1:${gwPort}/readyz`);
      },
      async upstreamAttempts() {
        const response = await drillFetch(`http://127.0.0.1:${mockPort}/__control/stats`, {
          headers: { authorization: `Bearer ${env.MOCK_CONTROL_TOKEN}` },
          signal: AbortSignal.timeout(5000),
        });
        if (!response.ok) throw new Error(`Mock stats returned HTTP ${response.status}`);
        const { attempts } = (await response.json()) as { attempts: Record<string, number> };
        return attempts[committedModel] ?? 0;
      },
    });

    const auditBeforeDump = await callInternal("GET", "/internal/v1/audit/conservation");
    if (
      !auditBeforeDump.ok ||
      auditBeforeDump.open_holds !== 0 ||
      auditBeforeDump.unknown_holds !== 0
    ) {
      throw new Error(`Post-SIGKILL conservation failed: ${JSON.stringify(auditBeforeDump)}`);
    }

    const walletOrig = await callInternal(
      "GET",
      `/internal/v1/wallets/${billingAccount.id}?currency=USD`,
    );
    if (
      walletOrig.reserved_atoms !== "0" ||
      walletOrig.spent_atoms !== String(resolutions.reduce((sum, item) => sum + item.customer, 185))
    ) {
      throw new Error(
        `Unexpected wallet state after SIGKILL recovery: ${JSON.stringify(walletOrig)}`,
      );
    }

    const liveId = crypto.randomUUID();
    const liveLedger = createLedgerEngine(checkDb, { enableLeases: false });
    try {
      const hold = await liveLedger.acquireHold({
        request_id: liveId,
        attempt_id: crypto.randomUUID(),
        billing_account_id: String(billingAccount.id),
        currency: "USD",
        operation: "chat",
        model: committedModel,
        idempotency_key: liveId,
        fingerprint: liveId,
        customer_atoms: "47",
        supplier_account_id: String(acc.id),
        supplier_channel_id: String(ch.id),
        supplier_currency: "USD",
        supplier_atoms: "13",
        expires_at: new Date(Date.now() + 300000).toISOString(),
      });
      if (!hold.ok || hold.replayed) throw Error("Failed to stage a live direct reservation");
    } finally {
      await liveLedger.drain();
    }
    const dumpFile = join(tempDir, "backup.sql");
    await runCommand(join(pgToolsDir, "pg_dump"), [
      "--dbname",
      targetUrl.toString(),
      "--file",
      dumpFile,
      "--no-owner",
      "--no-privileges",
    ]);
    await runCommand(join(pgToolsDir, "psql"), [
      "--quiet",
      "--dbname",
      restoredUrl.toString(),
      "--set",
      "ON_ERROR_STOP=1",
      "--file",
      dumpFile,
    ]);

    const restoredDb = createDatabase(restoredUrl.toString(), 4);
    try {
      await verifyRecoveredRequests(restoredDb);
      const restoredLedger = createLedgerEngine(restoredDb, { enableLeases: false });
      const liveAudit = await restoredLedger.auditConservation();
      const balance = await restoredLedger.getSupplierBalance(String(acc.id), "USD");
      if (!liveAudit.ok || liveAudit.open_holds !== 1 || balance?.reserved_atoms !== "13")
        throw Error("Live supplier obligation was lost or counted twice during restore");
      if (!(await restoredLedger.releaseHold(liveId)))
        throw Error("Failed to release restored reservation");
      await restoredLedger.drain();
      const restoredAudit = await restoredLedger.auditConservation();
      const restoredWallet = await restoredLedger.getWallet(String(billingAccount.id), "USD");
      if (
        !restoredAudit.ok ||
        restoredAudit.open_holds !== 0 ||
        restoredAudit.unknown_holds !== 0
      ) {
        throw new Error(`Restored DB conservation failed: ${JSON.stringify(restoredAudit)}`);
      }
      if (
        restoredWallet?.available_atoms !== walletOrig.available_atoms ||
        restoredWallet?.spent_atoms !== walletOrig.spent_atoms
      ) {
        throw new Error(`Restored wallet mismatch: ${JSON.stringify(restoredWallet)}`);
      }
      console.log(
        JSON.stringify({
          durability_verified: true,
          sigkill_recovered_holds: IN_FLIGHT,
          resolved_released: 8,
          resolved_settled: 8,
          post_commit_replay_verified: true,
          pg_dump_restore_verified: true,
          restored_direct_hold_released: true,
          conservation: restoredAudit,
        }),
      );
    } finally {
      await restoredDb.close();
    }
  } finally {
    await checkDb.close();
  }
} catch (error) {
  if (error !== interruption.signal.reason) throw error;
} finally {
  try {
    await Promise.all(procs.map(stopChild));
    await adminDb.unsafe(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
    await adminDb.unsafe(`DROP DATABASE IF EXISTS ${restoredDbName} WITH (FORCE)`);
  } finally {
    await adminDb.close();
    await rm(tempDir, { recursive: true, force: true });
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", terminate);
  }
}
