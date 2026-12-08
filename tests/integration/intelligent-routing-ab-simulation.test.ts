import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import { createLedgerEngine } from "@gateway/ledger";
import {
  buildSimulatedDialectUsage,
  computeSimulatedKvUsage,
  createPingOnlyStallResponse,
} from "../../apps/mock-providers/src/providers/agent-failover.ts";
import {
  consumeChatStream,
  createIntelligentRoutingFixture,
  internalCall,
  makeUsdProviderPrice,
  startMockUpstream,
} from "./intelligent-routing-fixture.ts";

const fixture = createIntelligentRoutingFixture("ab_sim", true);

const cohorts = ["baseline", "naive_failover", "intelligent"] as const;
const multiTurnScenarios = [
  "steady_healthy",
  "builtin_429_burst",
  "primary_503_outage",
  "primary_quota_402",
  "primary_ping_hang",
  "double_outage_lossy_surge",
] as const;

type CohortMode = (typeof cohorts)[number];
type MultiTurnScenario = (typeof multiTurnScenarios)[number];
type ScenarioName = MultiTurnScenario | "same_priority_degraded_peer";
type Runtime = ReturnType<typeof createGatewayRuntime>;
type Meter = readonly [input: string, cached: string, output: string];

const customerRate: Meter = ["3000000000000", "300000000000", "15000000000000"];
const primaryRate: Meter = ["2000000000000", "200000000000", "10000000000000"];
const backupRate: Meter = ["2600000000000", "260000000000", "13000000000000"];
const surgeLossyRate: Meter = ["3900000000000", "390000000000", "19500000000000"];

const sessionsPerScenario = 4;
const turnsPerSession = 5;
const degradedRequests = 60;
const stablePrefix = "agent context ".repeat(4_800);

const funding402Rule = {
  path: "error.code",
  equals: "insufficient_quota",
  when_http_status: [402],
  execution: "NOT_EXECUTED",
  retry_kind: "auth_error",
};
const outage503Rule = {
  path: "error.code",
  equals: "upstream_overloaded",
  when_http_status: [503],
  execution: "NOT_EXECUTED",
  retry_kind: "retryable",
};

type WorkloadState = {
  scenario: ScenarioName;
  mode: CohortMode;
  attempts: [number, number, number];
  degradedTurn: number;
};
type Invoice = { model: string; atoms: bigint };
type Delivery = {
  requestId: string;
  status: number;
  terminal: string | null;
  complete: boolean;
  failoverHeader: boolean;
  channelHeader: string | null;
  elapsedMs: number;
};
type HeldAttempt = {
  attempt_id: string;
  account_id: string;
  channel_id: string;
  provider_request_id?: string;
  held_atoms: string;
  state: string;
};
type MeasuredWorkload = WorkloadState & {
  deliveries: Delivery[];
  billed: number;
  customerAtoms: bigint;
  supplierAtoms: bigint;
  subsidyLossAtoms: bigint;
  reconciledUnknowns: number;
  customerUnknownHolds: number;
  totalInputTokens: number;
  cachedInputTokens: number;
  inPlace429Retries: number;
  marginGuardBlocked: number;
};

function sseFrame(data: unknown): string {
  return `data: ${JSON.stringify(data)}\n\n`;
}

function sseOkResponse(
  id: string,
  model: string,
  headers: Record<string, string>,
  usage: ReturnType<typeof computeSimulatedKvUsage>,
): Response {
  const frame = { id, object: "chat.completion.chunk", model };
  return new Response(
    sseFrame({ ...frame, choices: [{ index: 0, delta: { content: "ok" }, finish_reason: null }] }) +
      sseFrame({
        ...frame,
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        usage: buildSimulatedDialectUsage("openai", undefined, usage),
      }) +
      "data: [DONE]\n\n",
    { headers: { ...headers, "content-type": "text/event-stream" } },
  );
}

function atomsToUsd(atoms: bigint): string {
  const neg = atoms < 0n;
  const abs = neg ? -atoms : atoms;
  const whole = abs / 1_000_000_000_000_000_000n;
  const frac = ((abs % 1_000_000_000_000_000_000n) / 1_000_000_000_000n)
    .toString()
    .padStart(6, "0");
  return `${neg ? "-" : ""}${whole}.${frac}`;
}

function startSimulatedProvider(
  providerIndex: 0 | 1 | 2,
  label: string,
  rate: Meter,
  workloads: Map<string, WorkloadState>,
  invoices: Map<string, Invoice>,
) {
  const kvCache = new Map<string, number>();
  const rateLimitedSessions = new Set<string>();
  return startMockUpstream(label, async (request) => {
    if (new URL(request.url).pathname.endsWith("/models")) {
      return Response.json({ object: "list", data: [{ id: "m" }] });
    }
    const body = (await request.json()) as {
      model: string;
      prompt_cache_key?: string;
      messages: { role: string; content: string }[];
    };
    const workload = workloads.get(body.model);
    if (!workload) throw new Error(`Unknown model ${body.model}`);
    workload.attempts[providerIndex]++;
    const id = `sim_${label}_${crypto.randomUUID()}`;
    const headers = { "x-request-id": id };

    if (workload.scenario === "same_priority_degraded_peer") {
      if (providerIndex === 1) {
        workload.degradedTurn++;
        await Bun.sleep(140);
      }
      const usage = computeSimulatedKvUsage({
        model: body.model,
        dialect: "openai",
        body,
        kvCache,
        promptTokensOverride: 16_000,
        outputTokens: 300,
      });
      invoices.set(id, {
        model: body.model,
        atoms:
          BigInt(usage.uncachedInputTokens) * BigInt(rate[0]) +
          BigInt(usage.cachedInputTokens) * BigInt(rate[1]) +
          BigInt(usage.outputTokens) * BigInt(rate[2]),
      });
      return sseOkResponse(id, body.model, headers, usage);
    }

    const turn = Number(body.messages.at(-1)?.content);
    const sessionKey = body.prompt_cache_key ?? body.model;
    if (
      providerIndex === 0 &&
      workload.scenario === "builtin_429_burst" &&
      turn === 3 &&
      !rateLimitedSessions.has(sessionKey)
    ) {
      rateLimitedSessions.add(sessionKey);
      return Response.json(
        { error: { code: "rate_limit_exceeded", message: "TPM limit reached" } },
        { status: 429, headers: { ...headers, "retry-after": "0.12" } },
      );
    }
    if (providerIndex === 0 && workload.scenario === "primary_503_outage" && turn >= 3) {
      return Response.json(
        { error: { code: "upstream_overloaded", message: "primary outage" } },
        { status: 503, headers },
      );
    }
    if (providerIndex === 0 && workload.scenario === "primary_quota_402" && turn >= 3) {
      return Response.json(
        { error: { code: "insufficient_quota", message: "quota depleted" } },
        { status: 402, headers },
      );
    }
    if (workload.scenario === "double_outage_lossy_surge" && turn >= 3 && providerIndex < 2) {
      return Response.json(
        { error: { code: "upstream_overloaded", message: "double outage" } },
        { status: 503, headers },
      );
    }
    const stalled = providerIndex === 0 && workload.scenario === "primary_ping_hang" && turn === 3;
    const usage = computeSimulatedKvUsage({
      model: body.model,
      dialect: "openai",
      body,
      kvCache,
      promptTokensOverride: 32_000 + 8_000 * (turn - 1),
      outputTokens: 500,
    });
    invoices.set(id, {
      model: body.model,
      atoms:
        BigInt(usage.uncachedInputTokens) * BigInt(rate[0]) +
        BigInt(usage.cachedInputTokens) * BigInt(rate[1]) +
        BigInt(stalled ? 0 : usage.outputTokens) * BigInt(rate[2]),
    });
    if (stalled) return createPingOnlyStallResponse(request, 1_600, id, label);
    return sseOkResponse(id, body.model, headers, usage);
  });
}

async function seedSimulationCatalog(runtime: Runtime, urls: readonly [string, string, string]) {
  const put = async (path: string, body: unknown, method = "PUT") => {
    const res = await internalCall(runtime.internalApp, method, `/internal/v1${path}`, body);
    expect(res.status, `${path}: ${JSON.stringify(res.data)}`).toBe(path === "/prices" ? 201 : 200);
    return res.data;
  };
  const ba = await put("/billing-accounts", {
    name: "ab-sim-customer",
    currency: "USD",
    tpm: 200_000_000,
  });
  await put(
    `/wallets/${ba.id}/credits`,
    {
      currency: "USD",
      external_ref: "ab-sim-credit",
      kind: "CASH",
      amount_atoms: "1000000000000000000000",
    },
    "POST",
  );
  const key = await put("/api-keys", { billing_account_id: ba.id, name: "ab-sim-key" });
  const customerPrice = await put(
    "/prices",
    makeUsdProviderPrice("CUSTOMER", ...customerRate),
    "POST",
  );
  const supPrices = [
    await put("/prices", makeUsdProviderPrice("SUPPLIER", ...primaryRate), "POST"),
    await put("/prices", makeUsdProviderPrice("SUPPLIER", ...backupRate), "POST"),
    await put("/prices", makeUsdProviderPrice("SUPPLIER", ...surgeLossyRate), "POST"),
  ];
  const supIds: string[] = [];
  for (let i = 0; i < 3; i++) {
    const sup = await put("/upstream-accounts", { name: `ab-sim-sup-${i}` });
    supIds.push(String(sup.id));
    await put(
      `/upstream-accounts/${sup.id}/recharges`,
      {
        currency: "USD",
        external_ref: `ab-sim-topup-${i}`,
        amount_atoms: "1000000000000000000000",
      },
      "POST",
    );
  }

  return {
    apiKey: String(key.key),
    async registerWorkload(model: string, mode: CohortMode, scenario: ScenarioName) {
      const isDegradedPeer = scenario === "same_priority_degraded_peer";
      await put("/models", {
        name: model,
        operations: ["chat"],
        max_output_tokens: 512,
        routing_strategy: "WEIGHTED",
        adaptive_routing:
          mode === "intelligent"
            ? {
                operations: ["chat"],
                mode: "active",
                execution_policy: "route",
                first_content_target_ms: isDegradedPeer ? 60 : 1500,
                ...(isDegradedPeer ? {} : { cache_affinity_min_tokens: 1024 }),
                ...(scenario === "double_outage_lossy_surge"
                  ? {
                      margin_guard: {
                        default_mode: "budgeted_subsidy",
                        currency: "USD",
                        max_loss_per_request_atoms: "120000000000000000",
                        max_loss_per_hour_atoms: "150000000000000000",
                      },
                    }
                  : {}),
              }
            : false,
      });

      const channelIndices: (0 | 1 | 2)[] = isDegradedPeer
        ? [0, 1]
        : mode === "baseline"
          ? [0]
          : scenario === "double_outage_lossy_surge"
            ? [0, 1, 2]
            : [0, 1];

      for (const idx of channelIndices) {
        const ch = await put("/channels", {
          account_id: supIds[idx],
          kind: "openai",
          name: `${model}-ch${idx}`,
          base_url: urls[idx],
          api_key: "sim-key",
          rpm: 2000,
          concurrency: 100,
        });
        const useManualRules = scenario !== "builtin_429_burst";
        await put("/routes", {
          model_name: model,
          channel_id: ch.id,
          upstream_model: model,
          operations: ["chat"],
          billing_price_id: customerPrice.id,
          cost_version_id: supPrices[idx]!.id,
          priority: isDegradedPeer ? 10 : idx === 0 ? 10 : idx === 1 ? 5 : 1,
          weight: 100,
          adapter_overrides: {
            reconciliation_response_id_header: "x-request-id",
            ...(useManualRules ? { error_rules: [funding402Rule, outage503Rule] } : {}),
          },
          retry_policy: {
            max_attempts: mode === "baseline" ? 1 : channelIndices.length,
            first_content_timeout_ms: 1000,
            retry_on_ambiguous: true,
            ...(mode === "intelligent" && idx === 0 && !isDegradedPeer
              ? {
                  cache_429_in_place_retry: {
                    enabled: true,
                    min_input_tokens: 16_000,
                    max_wait_ms: 500,
                  },
                }
              : {}),
          },
        });
      }
    },
  };
}

async function sendStreamingChat(
  origin: string,
  apiKey: string,
  body: Record<string, unknown>,
  extraHeaders: Record<string, string> = {},
): Promise<Delivery> {
  const startedAt = performance.now();
  const res = await fetch(`${origin}/v1/chat/completions`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${apiKey}`,
      "content-type": "application/json",
      ...extraHeaders,
    },
    signal: AbortSignal.timeout(7_000),
    body: JSON.stringify({
      stream: true,
      stream_options: { include_usage: true },
      max_tokens: 512,
      ...body,
    }),
  });
  const requestId = res.headers.get("x-request-id")!;
  let complete = false;
  let terminal: string | null = null;
  if (res.ok) {
    const stream = await consumeChatStream(res);
    complete = stream.done && stream.errorCode === null && stream.text === "ok";
    terminal = stream.errorCode;
  } else {
    const payload = (await res.json()) as { error?: { code?: string } };
    terminal = payload.error?.code ?? null;
  }
  return {
    requestId,
    status: res.status,
    terminal,
    complete,
    failoverHeader: res.headers.get("x-gateway-failover") === "true",
    channelHeader: res.headers.get("x-gateway-channel"),
    elapsedMs: performance.now() - startedAt,
  };
}

async function runMultiTurnSession(
  origin: string,
  apiKey: string,
  model: string,
  sessionIndex: number,
): Promise<Delivery[]> {
  const deliveries: Delivery[] = [];
  const sessionKey = `${model}-s${sessionIndex}`;
  for (let turn = 1; turn <= turnsPerSession; turn++) {
    deliveries.push(
      await sendStreamingChat(
        origin,
        apiKey,
        {
          model,
          prompt_cache_key: sessionKey,
          messages: [
            { role: "system", content: stablePrefix + "tool output ".repeat((turn - 1) * 600) },
            { role: "user", content: String(turn) },
          ],
        },
        { "x-session-id": sessionKey },
      ),
    );
  }
  return deliveries;
}

async function runDegradedPeerWorkload(
  origin: string,
  apiKey: string,
  model: string,
): Promise<Delivery[]> {
  const deliveries: Delivery[] = [];
  for (let i = 0; i < degradedRequests; i++) {
    deliveries.push(
      await sendStreamingChat(origin, apiKey, {
        model,
        messages: [{ role: "user", content: `req-${i}` }],
      }),
    );
  }
  return deliveries;
}

async function auditAndMeasure(
  runtime: Runtime,
  ledger: ReturnType<typeof createLedgerEngine>,
  model: string,
  workload: WorkloadState,
  deliveries: Delivery[],
  invoices: Map<string, Invoice>,
): Promise<MeasuredWorkload> {
  const db = fixture.db;
  const ids = deliveries.map((d) => d.requestId);
  const holds = await db<{ request_id: string; state: string; supplier_holds: HeldAttempt[] }[]>`
    SELECT request_id, state, supplier_holds FROM public.billing_holds
    WHERE request_id = ANY(${ids}::uuid[])
  `;
  const charges = await db<
    {
      request_id: string;
      customer_atoms: string;
      supplier_cost_atoms: string;
      usage: Record<string, string>;
    }[]
  >`
    SELECT request_id, customer_atoms::text, supplier_cost_atoms::text, usage
    FROM public.billing_charges
    WHERE request_id = ANY(${ids}::uuid[])
  `;
  expect(charges.map((c) => c.request_id).sort()).toEqual(
    deliveries
      .filter((d) => d.complete)
      .map((d) => d.requestId)
      .sort(),
  );

  let reconciledUnknowns = 0;
  for (const hold of holds) {
    for (const attempt of hold.supplier_holds) {
      if (attempt.state !== "UNKNOWN") continue;
      const providerId = attempt.provider_request_id;
      const invoice = providerId ? invoices.get(providerId) : undefined;
      if (!providerId || !invoice) {
        throw new Error(`Missing invoice for UNKNOWN attempt ${attempt.attempt_id}`);
      }
      reconciledUnknowns++;
      const receipt = await internalCall(
        runtime.internalApp,
        "POST",
        "/internal/v1/reconciliation/receipts",
        {
          receipts: [
            {
              request_id: hold.request_id,
              attempt_id: attempt.attempt_id,
              account_id: attempt.account_id,
              channel_id: attempt.channel_id,
              currency: "USD",
              provider_request_id: providerId,
              evidence_ref: providerId,
              verdict: "FINAL",
              supplier_cost_atoms: invoice.atoms.toString(),
            },
          ],
        },
      );
      expect(receipt.status).toBe(200);
    }
  }
  if (reconciledUnknowns > 0) {
    expect((await ledger.processReconciliation(reconciledUnknowns)).receipts).toBe(
      reconciledUnknowns,
    );
  }

  const [unknownHoldRow] = await db<{ count: string }[]>`
    SELECT COUNT(*)::text AS count FROM public.billing_holds
    WHERE request_id = ANY(${ids}::uuid[]) AND state = 'UNKNOWN'
  `;
  const customerUnknownHolds = Number(unknownHoldRow!.count);

  const [expenseRow] = await db<{ atoms: string }[]>`
    SELECT (
      COALESCE((
        SELECT SUM(supplier_cost_atoms)
        FROM public.billing_charges
        WHERE request_id = ANY(${ids}::uuid[])
      ), 0) +
      COALESCE((
        SELECT SUM(entry.atoms)
        FROM public.ledger_entries entry
        WHERE entry.request_id = ANY(${ids}::uuid[])
          AND entry.side = 'SUPPLIER'
          AND entry.kind = 'SUPPLIER_COST'
          AND entry.account = 'upstream:expense'
          AND starts_with(entry.reference, 'supplier_attempt_resolution:')
      ), 0)
    )::text AS atoms
  `;
  const supplierAtoms = BigInt(expenseRow!.atoms);
  let expectedInvoiceAtoms = 0n;
  for (const inv of invoices.values()) {
    if (inv.model === model) expectedInvoiceAtoms += inv.atoms;
  }
  expect(supplierAtoms).toBe(expectedInvoiceAtoms);

  let customerAtoms = 0n;
  let subsidyLossAtoms = 0n;
  let totalInputTokens = 0;
  let cachedInputTokens = 0;
  for (const row of charges) {
    const cust = BigInt(row.customer_atoms);
    const sup = BigInt(row.supplier_cost_atoms);
    customerAtoms += cust;
    if (sup > cust) subsidyLossAtoms += sup - cust;
    const uncached = Number(row.usage.input_tokens ?? "0");
    const cached = Number(row.usage.cached_input_tokens ?? "0");
    totalInputTokens += uncached + cached;
    cachedInputTokens += cached;
  }

  await runtime.healthCollector.flush();
  const health = await internalCall(
    runtime.internalApp,
    "GET",
    `/internal/v1/health/channels/summary?window=1h&model=${encodeURIComponent(model)}`,
  );
  const channels = (health.data.channels as Record<string, unknown>[]) ?? [];
  const inPlace429Retries = channels.reduce((s, c) => s + Number(c.in_place_cache_retries ?? 0), 0);
  const marginGuardBlocked = channels.reduce((s, c) => s + Number(c.margin_guard_blocked ?? 0), 0);

  return {
    ...workload,
    deliveries,
    billed: charges.length,
    customerAtoms,
    supplierAtoms,
    subsidyLossAtoms,
    reconciledUnknowns,
    customerUnknownHolds,
    totalInputTokens,
    cachedInputTokens,
    inPlace429Retries,
    marginGuardBlocked,
  };
}

function summarizeGroup(rows: MeasuredWorkload[]) {
  const deliveries = rows.flatMap((r) => r.deliveries);
  const complete = deliveries.filter((d) => d.complete).length;
  const http200 = deliveries.filter((d) => d.status === 200).length;
  const failoverDelivered = deliveries.filter((d) => d.complete && d.failoverHeader).length;
  const customerAtoms = rows.reduce((s, r) => s + r.customerAtoms, 0n);
  const supplierAtoms = rows.reduce((s, r) => s + r.supplierAtoms, 0n);
  const marginAtoms = customerAtoms - supplierAtoms;
  const subsidyLossAtoms = rows.reduce((s, r) => s + r.subsidyLossAtoms, 0n);
  const totalInput = rows.reduce((s, r) => s + r.totalInputTokens, 0);
  const cachedInput = rows.reduce((s, r) => s + r.cachedInputTokens, 0);
  const durations = deliveries.map((d) => d.elapsedMs).sort((a, b) => a - b);
  const p50Ms = Math.round(durations[Math.floor(durations.length * 0.5)] ?? 0);
  const p95Ms = Math.round(durations[Math.ceil(durations.length * 0.95) - 1] ?? 0);
  const primaryCalls = rows.reduce((s, r) => s + r.attempts[0], 0);
  const backupCalls = rows.reduce((s, r) => s + r.attempts[1], 0);
  const surgeCalls = rows.reduce((s, r) => s + r.attempts[2], 0);
  const inPlace429Retries = rows.reduce((s, r) => s + r.inPlace429Retries, 0);
  const marginGuardBlocked = rows.reduce((s, r) => s + r.marginGuardBlocked, 0);
  const reconciledUnknowns = rows.reduce((s, r) => s + r.reconciledUnknowns, 0);
  const customerUnknownHolds = rows.reduce((s, r) => s + r.customerUnknownHolds, 0);
  const marginPct = customerAtoms > 0n ? Number((marginAtoms * 10_000n) / customerAtoms) / 100 : 0;
  const cacheHitPct = totalInput > 0 ? Math.round((cachedInput / totalInput) * 10_000) / 100 : 0;
  const costPerCompleteUsd =
    complete > 0 ? atomsToUsd(supplierAtoms / BigInt(complete)) : "0.000000";

  return {
    requests: deliveries.length,
    http200,
    complete,
    successRatePct: Math.round((complete / deliveries.length) * 10_000) / 100,
    failoverDelivered,
    inPlace429Retries,
    marginGuardBlocked,
    reconciledUnknowns,
    customerUnknownHolds,
    calls: { primary: primaryCalls, backup: backupCalls, surgeLossy: surgeCalls },
    cacheHitPct,
    customerUsd: atomsToUsd(customerAtoms),
    supplierUsd: atomsToUsd(supplierAtoms),
    grossMarginUsd: atomsToUsd(marginAtoms),
    grossMarginPct: marginPct,
    realizedSubsidyLossUsd: atomsToUsd(subsidyLossAtoms),
    costPerCompleteUsd,
    p50Ms,
    p95Ms,
  };
}

test("realistic 3-cohort A/B simulation compares no smart routing vs naive failover vs full intelligent routing on real Gateway, PG ledger, and Redis", async () => {
  const workloads = new Map<string, WorkloadState>();
  const invoices = new Map<string, Invoice>();
  const primary = startSimulatedProvider(0, "primary-A", primaryRate, workloads, invoices);
  const backup = startSimulatedProvider(1, "backup-B", backupRate, workloads, invoices);
  const surge = startSimulatedProvider(2, "surge-C", surgeLossyRate, workloads, invoices);

  let rngState = 0x20261208;
  const deterministicRandom = () => {
    rngState = (Math.imul(rngState, 1664525) + 1013904223) >>> 0;
    return rngState / 0x1_0000_0000;
  };
  const runtime = createGatewayRuntime({
    config: fixture.makeConfig({
      redisUrl: fixture.redisUrl,
      firstByteTimeoutMs: 5_000,
      streamEstimatedSettlement: false,
    }),
    db: fixture.db,
    wasmExecutor: null,
    routerOptions: {
      failureThreshold: 2,
      baseOpenMs: 60_000,
      slowStartWindowMs: 30_000,
      random: deterministicRandom,
    },
  });
  const ledger = createLedgerEngine(fixture.db);
  try {
    await runtime.start();
    using listener = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      idleTimeout: 120,
      fetch: (request, server) =>
        runtime.fetchPublic(
          request,
          { getPeerAddress: () => server.requestIP(request)?.address },
          { server, idleTimeoutSeconds: 120 },
        ),
    });
    const catalog = await seedSimulationCatalog(runtime, [primary.url, backup.url, surge.url]);
    const measured: MeasuredWorkload[] = [];

    for (const scenario of multiTurnScenarios) {
      for (const mode of cohorts) {
        const model = `ab-${mode}-${scenario}`;
        const state: WorkloadState = {
          scenario,
          mode,
          attempts: [0, 0, 0],
          degradedTurn: 0,
        };
        workloads.set(model, state);
        await catalog.registerWorkload(model, mode, scenario);
        const allDeliveries: Delivery[] = [];
        for (let s = 0; s < sessionsPerScenario; s++) {
          const turns = await runMultiTurnSession(listener.url.origin, catalog.apiKey, model, s);
          allDeliveries.push(...turns);
        }
        measured.push(
          await auditAndMeasure(runtime, ledger, model, state, allDeliveries, invoices),
        );
      }
    }

    for (const mode of cohorts) {
      const scenario: ScenarioName = "same_priority_degraded_peer";
      const model = `ab-${mode}-${scenario}`;
      const state: WorkloadState = {
        scenario,
        mode,
        attempts: [0, 0, 0],
        degradedTurn: 0,
      };
      workloads.set(model, state);
      await catalog.registerWorkload(model, mode, scenario);
      const deliveries = await runDegradedPeerWorkload(listener.url.origin, catalog.apiKey, model);
      measured.push(await auditAndMeasure(runtime, ledger, model, state, deliveries, invoices));
    }

    const audit = await ledger.auditConservation();
    expect(audit).toMatchObject({
      ok: true,
      unbalanced_journals: 0,
      supplier_ledger_mismatches: 0,
      customer_ledger_mismatches: 0,
      wallet_mismatches: 0,
      open_holds: 0,
    });
    const [totalLedgerExpense] = await fixture.db<{ atoms: string }[]>`
      SELECT COALESCE(SUM(atoms), 0)::text AS atoms FROM public.ledger_entries
      WHERE side = 'SUPPLIER' AND account = 'upstream:expense'
    `;
    const totalInvoices = [...invoices.values()].reduce((sum, inv) => sum + inv.atoms, 0n);
    expect(BigInt(totalLedgerExpense!.atoms)).toBe(totalInvoices);

    const allScenarios: ScenarioName[] = [...multiTurnScenarios, "same_priority_degraded_peer"];
    const report = cohorts.map((mode) => {
      const rows = measured.filter((r) => r.mode === mode);
      return {
        mode,
        total: summarizeGroup(rows),
        scenarios: Object.fromEntries(
          allScenarios.map((scenario) => [
            scenario,
            summarizeGroup(rows.filter((r) => r.scenario === scenario)),
          ]),
        ),
      };
    });
    console.log(`AB_SIMULATION_REPORT ${JSON.stringify(report)}`);

    const [baseline, naive, intelligent] = report;
    expect(baseline!.total.complete).toBeLessThan(naive!.total.complete);
    expect(intelligent!.total.complete).toBeGreaterThan(baseline!.total.complete);
    expect(baseline!.total.customerUnknownHolds).toBe(4);
    expect(naive!.total.customerUnknownHolds).toBe(0);
    expect(intelligent!.total.customerUnknownHolds).toBe(0);

    const naive429 = naive!.scenarios.builtin_429_burst!;
    const intel429 = intelligent!.scenarios.builtin_429_burst!;
    expect(intel429.complete).toBe(20);
    expect(intel429.calls.backup).toBe(0);
    expect(intel429.inPlace429Retries).toBe(4);
    expect(intel429.failoverDelivered).toBe(0);
    expect(Number(intel429.supplierUsd)).toBeLessThan(Number(naive429.supplierUsd));

    const intel503 = intelligent!.scenarios.primary_503_outage!;
    expect(intel503.complete).toBe(20);
    expect(intel503.failoverDelivered).toBeGreaterThan(0);

    const naiveSurge = naive!.scenarios.double_outage_lossy_surge!;
    const intelSurge = intelligent!.scenarios.double_outage_lossy_surge!;
    expect(naiveSurge.complete).toBe(20);
    expect(intelSurge.calls.surgeLossy).toBeGreaterThan(0);
    expect(intelSurge.marginGuardBlocked).toBeGreaterThan(0);
    expect(Number(intelSurge.realizedSubsidyLossUsd)).toBeGreaterThan(0);
    expect(Number(intelSurge.realizedSubsidyLossUsd)).toBeLessThanOrEqual(0.15);
    expect(Number(intelSurge.realizedSubsidyLossUsd)).toBeLessThan(
      Number(naiveSurge.realizedSubsidyLossUsd),
    );

    const baseDegraded = baseline!.scenarios.same_priority_degraded_peer!;
    const intelDegraded = intelligent!.scenarios.same_priority_degraded_peer!;
    expect(intelDegraded.complete).toBe(degradedRequests);
    expect(baseDegraded.complete).toBe(degradedRequests);
    expect(intelDegraded.calls.backup).toBeLessThan(baseDegraded.calls.backup);
    expect(Number(intelDegraded.supplierUsd)).toBeLessThan(Number(baseDegraded.supplierUsd));
  } finally {
    await ledger.drain();
    await runtime.close();
    await Promise.all([primary.stop(), backup.stop(), surge.stop()]);
  }
}, 60_000);
