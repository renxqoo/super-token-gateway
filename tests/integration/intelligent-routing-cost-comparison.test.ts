import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import { createLedgerEngine } from "@gateway/ledger";
import {
  buildSimulatedDialectUsage,
  computeSimulatedKvUsage,
  createPingOnlyStallResponse,
} from "../../apps/mock-providers/src/providers/agent-failover.ts";
import {
  CACHE_429_NOT_EXECUTED_FIXTURE,
  consumeChatStream,
  createIntelligentRoutingFixture,
  internalCall,
  makeUsdProviderPrice,
  startMockUpstream,
} from "./intelligent-routing-fixture.ts";

const fixture = createIntelligentRoutingFixture("route_compare", true);
const modes = ["fixed", "failover", "cache_aware"] as const;
const scenarios = [
  "healthy",
  "short_429",
  "quota_402",
  "first_content_timeout",
  "interrupted",
] as const;
const repetitions = 4;
const turns = 5;

type Mode = (typeof modes)[number];
type Scenario = (typeof scenarios)[number];
type Runtime = ReturnType<typeof createGatewayRuntime>;
type Meter = readonly [input: string, cached: string, output: string];

const customerRate: Meter = ["3000000000000", "300000000000", "15000000000000"];
const primaryRate: Meter = ["2000000000000", "200000000000", "10000000000000"];
const backupRate: Meter = ["2600000000000", "260000000000", "13000000000000"];
const fundingRule = {
  path: "error.code",
  equals: "insufficient_quota",
  when_http_status: [402],
  execution: "NOT_EXECUTED",
  retry_kind: "auth_error",
};
const prefix = "stable source material ".repeat(6_000);

type Workload = { scenario: Scenario; mode: Mode; attempts: [number, number] };
type Invoice = { model: string; atoms: bigint };
type Delivery = {
  requestId: string;
  status: number;
  terminal: string | null;
  complete: boolean;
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
type Cohort = Workload & {
  deliveries: Delivery[];
  billed: number;
  customerAtoms: bigint;
  supplierBeforeReceiptsAtoms: bigint;
  supplierAtoms: bigint;
  unresolvedBeforeReceiptsAtoms: bigint;
  supplierAttemptsAwaitingReceipt: number;
};

function sseFrame(data: unknown): string {
  return `data: ${JSON.stringify(data)}\n\n`;
}

function startProvider(
  index: 0 | 1,
  rate: Meter,
  workloadByModel: Map<string, Workload>,
  invoices: Map<string, Invoice>,
) {
  const cache = new Map<string, number>();
  const rateLimitedModels = new Set<string>();
  return startMockUpstream(index === 0 ? "primary" : "backup", async (request) => {
    if (new URL(request.url).pathname.endsWith("/models")) {
      return Response.json({ object: "list", data: [] });
    }
    const body = (await request.json()) as {
      model: string;
      messages: { role: string; content: string }[];
    };
    const workload = workloadByModel.get(body.model);
    if (!workload) throw new Error(`Unregistered workload ${body.model}`);
    workload.attempts[index]++;
    const turn = Number(body.messages.at(-1)?.content);
    if (!Number.isInteger(turn) || turn < 1 || turn > turns) throw new Error("Invalid turn");
    const id = `mock_${crypto.randomUUID()}`;
    const headers = { "x-request-id": id };

    if (
      index === 0 &&
      workload.scenario === "short_429" &&
      turn === 3 &&
      !rateLimitedModels.has(body.model)
    ) {
      rateLimitedModels.add(body.model);
      return Response.json(
        { error: { code: CACHE_429_NOT_EXECUTED_FIXTURE.equals } },
        { status: 429, headers: { ...headers, "retry-after": "0.15" } },
      );
    }
    if (index === 0 && workload.scenario === "quota_402" && turn >= 3) {
      return Response.json({ error: { code: "insufficient_quota" } }, { status: 402, headers });
    }
    const stalled = index === 0 && workload.scenario === "first_content_timeout" && turn === 3;
    const interrupted = index === 0 && workload.scenario === "interrupted" && turn === 3;
    const usage = computeSimulatedKvUsage({
      model: body.model,
      dialect: "openai",
      body,
      kvCache: cache,
      promptTokensOverride: 32_000 + 8_000 * (turn - 1),
      outputTokens: interrupted ? 100 : 500,
    });
    invoices.set(id, {
      model: body.model,
      atoms:
        BigInt(usage.uncachedInputTokens) * BigInt(rate[0]) +
        BigInt(usage.cachedInputTokens) * BigInt(rate[1]) +
        BigInt(stalled ? 0 : usage.outputTokens) * BigInt(rate[2]),
    });
    if (stalled) return createPingOnlyStallResponse(request, 1_600, id, "primary");
    const frame = { id, object: "chat.completion.chunk", model: body.model };
    const delta = sseFrame({
      ...frame,
      choices: [
        { index: 0, delta: { content: interrupted ? "partial" : "complete" }, finish_reason: null },
      ],
    });
    const terminal = sseFrame({
      ...frame,
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      usage: buildSimulatedDialectUsage("openai", undefined, usage),
    });
    return new Response(interrupted ? delta : delta + terminal + "data: [DONE]\n\n", {
      headers: { ...headers, "content-type": "text/event-stream" },
    });
  });
}

async function seedCatalog(runtime: Runtime, upstreams: readonly [string, string]) {
  const put = async (path: string, body: unknown, method = "PUT") => {
    const result = await internalCall(runtime.internalApp, method, `/internal/v1${path}`, body);
    expect(result.status, `${path}: ${JSON.stringify(result.data)}`).toBe(
      path === "/prices" ? 201 : 200,
    );
    return result.data;
  };
  const account = await put("/billing-accounts", {
    name: "comparison-customer",
    currency: "USD",
    tpm: 100_000_000,
  });
  await put(
    `/wallets/${account.id}/credits`,
    {
      currency: "USD",
      external_ref: "comparison-credit",
      kind: "CASH",
      amount_atoms: "1000000000000000000000",
    },
    "POST",
  );
  const apiKey = await put("/api-keys", { billing_account_id: account.id, name: "comparison" });
  const customer = await put("/prices", makeUsdProviderPrice("CUSTOMER", ...customerRate), "POST");
  const prices = [
    await put("/prices", makeUsdProviderPrice("SUPPLIER", ...primaryRate), "POST"),
    await put("/prices", makeUsdProviderPrice("SUPPLIER", ...backupRate), "POST"),
  ];
  const supplierIds: string[] = [];
  for (const index of [0, 1] as const) {
    const supplier = await put("/upstream-accounts", { name: `comparison-supplier-${index}` });
    supplierIds.push(String(supplier.id));
    await put(
      `/upstream-accounts/${supplier.id}/recharges`,
      {
        currency: "USD",
        external_ref: "comparison-credit",
        amount_atoms: "1000000000000000000000",
      },
      "POST",
    );
  }

  return {
    apiKey: String(apiKey.key),
    async addWorkload(model: string, { mode }: Workload) {
      await put("/models", {
        name: model,
        operations: ["chat"],
        max_output_tokens: 512,
        routing_strategy: "WEIGHTED",
        adaptive_routing:
          mode === "cache_aware"
            ? {
                operations: ["chat"],
                mode: "active",
                execution_policy: "route",
                first_content_target_ms: 1500,
              }
            : false,
      });
      for (const index of [0, 1] as const) {
        if (index === 1 && mode === "fixed") break;
        const channel = await put("/channels", {
          account_id: supplierIds[index],
          kind: "openai",
          name: `${model}-${index === 0 ? "primary" : "backup"}`,
          base_url: upstreams[index],
          api_key: "simulated-provider-only",
          rpm: 1000,
          concurrency: 50,
        });
        await put("/routes", {
          model_name: model,
          channel_id: channel.id,
          upstream_model: model,
          operations: ["chat"],
          billing_price_id: customer.id,
          cost_version_id: prices[index]!.id,
          priority: index === 0 ? 10 : 5,
          weight: 100,
          adapter_overrides: {
            reconciliation_response_id_header: "x-request-id",
            error_rules: [CACHE_429_NOT_EXECUTED_FIXTURE, fundingRule],
          },
          retry_policy: {
            max_attempts: mode === "fixed" ? 1 : 2,
            first_content_timeout_ms: 1000,
            retry_on_ambiguous: true,
            ...(mode === "cache_aware" && index === 0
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

async function deliver(origin: string, apiKey: string, model: string): Promise<Delivery[]> {
  const deliveries: Delivery[] = [];
  for (let turn = 1; turn <= turns; turn++) {
    const sentAt = performance.now();
    const response = await fetch(`${origin}/v1/chat/completions`, {
      method: "POST",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      signal: AbortSignal.timeout(7_000),
      body: JSON.stringify({
        model,
        stream: true,
        stream_options: { include_usage: true },
        prompt_cache_key: `comparison-${model}`,
        max_tokens: 512,
        messages: [
          { role: "system", content: prefix + "previous tool output ".repeat((turn - 1) * 1500) },
          { role: "user", content: String(turn) },
        ],
      }),
    });
    const requestId = response.headers.get("x-request-id");
    if (!requestId) throw new Error("Missing gateway request ID");
    let complete = false;
    let terminal: string | null = null;
    if (response.ok) {
      const stream = await consumeChatStream(response);
      complete = stream.done && stream.errorCode === null && stream.text === "complete";
      terminal = stream.errorCode;
    } else {
      const payload = (await response.json()) as { error?: { code?: string } };
      terminal = payload.error?.code ?? null;
    }
    deliveries.push({
      requestId,
      status: response.status,
      terminal,
      complete,
      elapsedMs: performance.now() - sentAt,
    });
  }
  return deliveries;
}

async function measureCohort(
  runtime: Runtime,
  ledger: ReturnType<typeof createLedgerEngine>,
  model: string,
  cohort: Workload,
  deliveries: Delivery[],
  invoices: Map<string, Invoice>,
): Promise<Cohort> {
  const ids = deliveries.map(({ requestId }) => requestId);
  const db = fixture.db;
  const holds = await db<{ request_id: string; supplier_holds: HeldAttempt[] }[]>`
    SELECT request_id, supplier_holds FROM public.billing_holds
    WHERE request_id = ANY(${ids}::uuid[])
  `;
  const charges = await db<{ request_id: string; customer_atoms: string }[]>`
    SELECT request_id, customer_atoms::text FROM public.billing_charges
    WHERE request_id = ANY(${ids}::uuid[])
  `;
  expect(charges.map((row) => row.request_id).sort()).toEqual(
    deliveries
      .filter(({ complete }) => complete)
      .map(({ requestId }) => requestId)
      .sort(),
  );

  const readSupplierExpense = async () => {
    const [row] = await db<{ atoms: string }[]>`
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
    return BigInt(row!.atoms);
  };
  const supplierBeforeReceiptsAtoms = await readSupplierExpense();
  let unresolvedBeforeReceiptsAtoms = 0n;
  let supplierAttemptsAwaitingReceipt = 0;
  for (const hold of holds) {
    for (const attempt of hold.supplier_holds) {
      if (attempt.state !== "UNKNOWN") continue;
      const providerId = attempt.provider_request_id;
      const invoice = providerId ? invoices.get(providerId) : undefined;
      if (!providerId || !invoice)
        throw new Error(`Missing supplier invoice for ${attempt.attempt_id}`);
      expect(invoice.model).toBe(model);
      unresolvedBeforeReceiptsAtoms += BigInt(attempt.held_atoms);
      supplierAttemptsAwaitingReceipt++;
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
      expect(receipt).toMatchObject({ status: 200, data: { results: [{ status: "accepted" }] } });
    }
  }
  if (supplierAttemptsAwaitingReceipt) {
    expect((await ledger.processReconciliation(supplierAttemptsAwaitingReceipt)).receipts).toBe(
      supplierAttemptsAwaitingReceipt,
    );
  }
  const supplierAtoms = await readSupplierExpense();
  let expectedSupplierAtoms = 0n;
  for (const invoice of invoices.values()) {
    if (invoice.model === model) expectedSupplierAtoms += invoice.atoms;
  }
  expect(supplierAtoms).toBe(expectedSupplierAtoms);
  return {
    ...cohort,
    deliveries,
    billed: charges.length,
    customerAtoms: charges.reduce((sum, row) => sum + BigInt(row.customer_atoms), 0n),
    supplierBeforeReceiptsAtoms,
    supplierAtoms,
    unresolvedBeforeReceiptsAtoms,
    supplierAttemptsAwaitingReceipt,
  };
}

function summarize(cohorts: Cohort[]) {
  const deliveries = cohorts.flatMap((cohort) => cohort.deliveries);
  const durations = deliveries.map(({ elapsedMs }) => elapsedMs).sort((a, b) => a - b);
  const sumAtoms = (
    field:
      | "customerAtoms"
      | "supplierAtoms"
      | "supplierBeforeReceiptsAtoms"
      | "unresolvedBeforeReceiptsAtoms",
  ) => cohorts.reduce((sum, row) => sum + row[field], 0n).toString();
  return {
    requests: deliveries.length,
    http200: deliveries.filter(({ status }) => status === 200).length,
    complete: deliveries.filter(({ complete }) => complete).length,
    billed: cohorts.reduce((sum, cohort) => sum + cohort.billed, 0),
    supplierCalls: cohorts.reduce(
      (sum, cohort) => sum + cohort.attempts[0] + cohort.attempts[1],
      0,
    ),
    backupCalls: cohorts.reduce((sum, cohort) => sum + cohort.attempts[1], 0),
    supplierAttemptsReconciled: cohorts.reduce(
      (sum, cohort) => sum + cohort.supplierAttemptsAwaitingReceipt,
      0,
    ),
    customerAtoms: sumAtoms("customerAtoms"),
    supplierBeforeReceiptsAtoms: sumAtoms("supplierBeforeReceiptsAtoms"),
    supplierAtoms: sumAtoms("supplierAtoms"),
    unresolvedBeforeReceiptsAtoms: sumAtoms("unresolvedBeforeReceiptsAtoms"),
    failures: Object.fromEntries(
      Map.groupBy(
        deliveries.filter(({ complete }) => !complete),
        ({ status, terminal }) => `${status} ${terminal ?? "incomplete"}`,
      )
        .entries()
        .map(([kind, attempts]) => [kind, attempts.length]),
    ),
    p95Ms: Math.round(durations[Math.ceil(durations.length * 0.95) - 1]!),
  };
}

test("paired streaming workloads measure automatic failover delivery and reconciled supplier cost", async () => {
  const workloads = new Map<string, Workload>();
  const invoices = new Map<string, Invoice>();
  const primary = startProvider(0, primaryRate, workloads, invoices);
  const backup = startProvider(1, backupRate, workloads, invoices);
  const runtime = createGatewayRuntime({
    config: fixture.makeConfig({
      redisUrl: fixture.redisUrl,
      firstByteTimeoutMs: 5_000,
      streamEstimatedSettlement: false,
    }),
    db: fixture.db,
    wasmExecutor: null,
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
    const ready = await fetch(new URL("/readyz", listener.url));
    expect(ready.status).toBe(200);
    await ready.text();
    const catalog = await seedCatalog(runtime, [primary.url, backup.url]);
    const measured: Cohort[] = [];
    for (let run = 0; run < repetitions; run++) {
      for (const scenario of scenarios) {
        const models = [];
        for (const mode of modes) {
          const model = `comparison-${mode}-${scenario}-${run}`;
          const cohort: Workload = { mode, scenario, attempts: [0, 0] };
          workloads.set(model, cohort);
          await catalog.addWorkload(model, cohort);
          models.push({ model, cohort });
        }
        const outputs = await Promise.all(
          models.map(({ model }) => deliver(listener.url.origin, catalog.apiKey, model)),
        );
        for (const [index, { model, cohort }] of models.entries()) {
          measured.push(
            await measureCohort(runtime, ledger, model, cohort, outputs[index]!, invoices),
          );
        }
      }
    }
    const audit = await ledger.auditConservation();
    expect(audit).toMatchObject({
      ok: true,
      unbalanced_journals: 0,
      supplier_ledger_mismatches: 0,
    });
    const [totalLedgerExpense] = await fixture.db<{ atoms: string }[]>`
      SELECT COALESCE(SUM(atoms), 0)::text AS atoms FROM public.ledger_entries
      WHERE side = 'SUPPLIER' AND account = 'upstream:expense'
    `;
    const totalInvoices = [...invoices.values()].reduce((sum, inv) => sum + inv.atoms, 0n);
    expect(BigInt(totalLedgerExpense!.atoms)).toBe(totalInvoices);
    const result = modes.map((mode) => {
      const cohorts = measured.filter((cohort) => cohort.mode === mode);
      return {
        mode,
        ...summarize(cohorts),
        scenarios: scenarios.map((scenario) => ({
          scenario,
          ...summarize(cohorts.filter((cohort) => cohort.scenario === scenario)),
        })),
      };
    });
    console.log(`ROUTING_COMPARISON ${JSON.stringify(result)}`);
    const [fixed, failover, cacheAware] = result;
    expect(fixed?.backupCalls).toBe(0);
    expect(fixed?.scenarios.map(({ complete }) => complete)).toEqual([20, 8, 8, 16, 16]);
    expect(failover?.scenarios.map(({ complete }) => complete)).toEqual([20, 20, 20, 20, 16]);
    expect(cacheAware?.scenarios.map(({ complete }) => complete)).toEqual([20, 20, 20, 20, 16]);
    const plain429 = failover!.scenarios.find(({ scenario }) => scenario === "short_429")!;
    const cached429 = cacheAware!.scenarios.find(({ scenario }) => scenario === "short_429")!;
    expect(cached429.backupCalls).toBe(0);
    expect(BigInt(cached429.supplierAtoms)).toBeLessThan(BigInt(plain429.supplierAtoms));
  } finally {
    await ledger.drain();
    await runtime.close();
    await Promise.all([primary.stop(), backup.stop()]);
  }
}, 60_000);
