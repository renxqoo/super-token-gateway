import { expect, test } from "bun:test";
import type { AcquireHoldInput, CommitTerminalInput, SwitchSupplierInput } from "@gateway/ledger";
import {
  addBackupChannel,
  makeGatewayFixture,
  okMessageJson,
  postBudgetRequest,
} from "./output-clamping-fixture.ts";
import { makeConfig, makeFakeDeps } from "./proxy-fixture.ts";
import { invokeInference, jsonBody } from "./proxy-response-harness.ts";

const one = { numerator: "1", denominator: "1" };
const half = { numerator: "1", denominator: "2" };

function observeBudget(deps: ReturnType<typeof makeFakeDeps>, budget: bigint) {
  const quotes: [string | null, string][] = [];
  const usage: Record<string, unknown>[] = [];
  const committed: string[] = [];
  const reservation = (
    customer: string | null,
    supplier: string,
    clamp: AcquireHoldInput["clamp_to_budget"],
  ) => {
    quotes.push([customer, supplier]);
    return customer !== null && BigInt(customer) > budget
      ? (clamp?.(budget) ?? { clamped: false })
      : null;
  };
  Object.assign(deps.ledger, {
    async acquireHold(input: AcquireHoldInput) {
      const result = reservation(input.customer_atoms, input.supplier_atoms, input.clamp_to_budget);
      if (result && !result.clamped)
        return { ok: false, code: "insufficient_balance", message: "Insufficient funds" };
      return {
        ok: true,
        replayed: false,
        request_id: input.request_id,
        wallet_id: "test-wallet",
        held_atoms: result?.customer_atoms ?? input.customer_atoms,
        credit_atoms: "0",
        supplier_cell: 0,
        ...(result ? { effective_output_bound: result.output_bound } : {}),
      };
    },
    async switchSupplierAttempt(input: SwitchSupplierInput) {
      const amount = input.required_customer_atoms ?? null;
      const result = reservation(amount, input.next_supplier_atoms, input.clamp_to_budget);
      if (result && !result.clamped)
        return { ok: false, code: "insufficient_balance", message: "Insufficient funds" };
      return {
        ok: true,
        next_cell: 0,
        held_atoms: result?.customer_atoms ?? amount ?? String(budget),
        ...(result ? { effective_output_bound: result.output_bound } : {}),
      };
    },
    async commitTerminal(input: { usage: Record<string, unknown>; channel_id: string }) {
      committed.push(input.channel_id);
      usage.push(input.usage);
      return { ok: true, charge_id: "test-charge", supplier_cost_atoms: "3" };
    },
  });
  return { quotes, usage, committed };
}

function observeWire(deps: ReturnType<typeof makeFakeDeps>, primaryFails = false, chat = false) {
  const outbound: [string, number][] = [];
  const send = async (url: URL, request: Parameters<typeof deps.transport.fetchFast>[1]) => {
    const body = JSON.parse(
      typeof request.body === "string" ? request.body : await new Response(request.body).text(),
    ) as Record<string, number>;
    outbound.push([url.port, (body.max_tokens ?? body.max_completion_tokens)!]);
    if (primaryFails && url.port === "18081") {
      return {
        fast: true as const,
        status: 503,
        contentType: "application/json",
        headers: { "content-type": "application/json" },
        body: new TextEncoder().encode('{"error":{"message":"overloaded"}}'),
      };
    }
    return {
      ...okMessageJson("success", "budget-model"),
      ...(chat ? { body: new TextEncoder().encode(jsonBody) } : {}),
    };
  };
  deps.transport.prepareDispatch = async (url) => ({
    fetchFast: (request) => send(url, request),
    release() {},
  });
  deps.transport.fetchFast = send;
  return outbound;
}

test.each([18, 19])(
  "symptom: context admission does not check the actual budget-clamped output limit %s",
  async (budget) => {
    const model = "budget-context";
    const { snap, rawKey } = makeGatewayFixture({
      model,
      maxOutputTokens: 64,
      customerRates: { output_tokens: one },
      supplierRates: { output_tokens: half },
    });
    snap.models.get(model)!.context_length = 64;
    const deps = makeFakeDeps(snap, makeConfig({ minClampedOutputTokens: 8 }));
    const outbound = observeWire(deps);
    const { usage } = observeBudget(deps, BigInt(budget));
    const response = await postBudgetRequest(deps, rawKey, {
      model,
      max_tokens: 64,
      messages: [{ role: "user", content: "a".repeat(184) }],
    });
    const wire = await response.text();
    if (budget === 18) {
      expect(response.status, wire).toBe(200);
      expect(response.headers.get("x-gateway-clamped-max-tokens")).toBe("18");
      expect(outbound.map((entry) => entry[1])).toEqual([18]);
      expect(usage).toHaveLength(1);
    } else {
      expect(response.status, wire).toBe(400);
      expect(JSON.parse(wire).error.code).toBe("context_length_exceeded");
      expect(outbound).toEqual([]);
      expect(usage).toEqual([]);
    }
  },
);

test.each(["signed", "renamed", "replaced"] as const)(
  "symptom: context accounting loses input or output when the request is adapted (%s)",
  async (mode) => {
    const model = "adapted-context";
    const { snap, rawKey, channelId, route, custPriceId, supPriceId } = makeGatewayFixture({
      model,
      maxOutputTokens: 64,
      customerRates: { input_tokens: one },
      supplierRates: { input_tokens: one },
    });
    snap.models.get(model)!.context_length = 64;
    for (const id of [custPriceId, supPriceId])
      snap.prices.get(id)!.ceilings.input_tokens = mode === "replaced" ? "3" : "500";
    const plugin = snap.plugins.get(snap.channels.get(channelId)!.adapter_version_id)!;
    plugin.builtin = false;
    plugin.provider_config = {
      ...plugin.provider_config!,
      ...(mode === "signed"
        ? { auth: { scheme: "query", param_name: "fixture" } }
        : { base_dialect: "passthrough" }),
    };
    route.adapter_overrides = {
      request_transforms:
        mode === "signed"
          ? [{ op: "force_set", path: "max_tokens", value: 18 }]
          : mode === "renamed"
            ? [{ op: "rename", from: "messages", to: "turns" }]
            : [{ op: "force_set", path: "messages", value: [{ role: "user", content: "OK" }] }],
    };
    const deps = makeFakeDeps(snap, makeConfig());
    deps.snapshot.decryptChannelSecret = () => "fixture-key";
    const outbound = observeWire(deps);
    const { usage } = observeBudget(deps, 10000n);
    const response = await postBudgetRequest(deps, rawKey, {
      model,
      max_tokens: mode === "signed" ? 64 : 18,
      messages: [{ role: "user", content: "a".repeat(mode === "signed" ? 184 : 185) }],
    });
    const wire = await response.text();
    expect(response.status, wire).toBe(mode === "renamed" ? 400 : 200);
    expect(outbound.map((entry) => entry[1])).toEqual(mode === "renamed" ? [] : [18]);
    expect(usage).toHaveLength(mode === "renamed" ? 0 : 1);
  },
);

test("symptom: exhausting same-model channels loses the context-window fallback after a known upstream failure", async () => {
  const model = "short-context";
  const fallback = "long-context";
  const { snap, rawKey, channelId, route } = makeGatewayFixture({
    model,
    maxOutputTokens: 64,
    baseUrl: "http://127.0.0.1:18081",
    customerRates: { output_tokens: one },
    supplierRates: { output_tokens: half },
  });
  const channel = snap.channels.get(channelId)!;
  const sameModel = addBackupChannel(snap, channel, { base_url: "http://127.0.0.1:18082" });
  const biggerModel = addBackupChannel(snap, channel, { base_url: "http://127.0.0.1:18083" });
  const baseModel = snap.models.get(model)!;
  snap.models.set(model, { ...baseModel, context_length: 64 });
  snap.models.set(fallback, { ...baseModel, name: fallback, context_length: 128 });
  route.retry_policy = { max_attempts: 2 };
  const replacement = {
    ...route,
    id: crypto.randomUUID(),
    channel_id: sameModel,
    priority: route.priority - 1,
  };
  route.adapter_overrides = {
    request_transforms: [{ op: "force_set", path: "max_tokens", value: 18 }],
  };
  snap.routesByModel.get(model)!.push(replacement);
  snap.routesByModel.set(fallback, [
    { ...replacement, id: crypto.randomUUID(), channel_id: biggerModel, model_name: fallback },
  ]);
  const deps = makeFakeDeps(snap, makeConfig({ minClampedOutputTokens: 0 }));
  const outbound = observeWire(deps, true);
  observeBudget(deps, 1000n);
  const response = await postBudgetRequest(deps, rawKey, {
    model,
    max_tokens: 64,
    context_window_fallbacks: [fallback],
    messages: [{ role: "user", content: "a".repeat(184) }],
  });
  expect(response.status, await response.text()).toBe(200);
  expect(response.headers.get("x-gateway-fallback-reason")).toBe("context_window_exceeded");
  expect(response.headers.get("x-gateway-routed-model")).toBe(fallback);
  expect(outbound).toEqual([
    ["18081", 18],
    ["18083", 64],
  ]);
});

test.each([
  {
    budget: 128n,
    rate: { numerator: "1", denominator: "128" },
    minimum: 0,
    expected: 16_384,
    primary: false,
  },
  { budget: 768n, rate: half, minimum: 1024, expected: 1024, primary: true },
  { budget: 1024n, rate: half, minimum: 1500, expected: 1500, primary: true },
])(
  "symptom: an unaffordable route or inherited bound skips an affordable backup at $expected tokens",
  async ({ budget, rate, minimum, expected, primary }) => {
    const fx = makeGatewayFixture({
      model: "budget-model",
      maxOutputTokens: 16_384,
      baseUrl: "http://127.0.0.1:18081",
      customerRates: { output_tokens: one },
      supplierRates: { output_tokens: half },
    });
    const channel = addBackupChannel(fx.snap, fx.snap.channels.get(fx.channelId)!, {
      name: "budget-backup",
      base_url: "http://127.0.0.1:18082",
    });
    const backupPrice = crypto.randomUUID();
    fx.snap.prices.set(backupPrice, {
      ...fx.snap.prices.get(fx.custPriceId)!,
      id: backupPrice,
      rates: { output_tokens: rate },
    });
    fx.snap.routesByModel.set("budget-model", [
      fx.route,
      {
        ...fx.route,
        id: crypto.randomUUID(),
        channel_id: channel,
        billing_price_id: backupPrice,
        priority: 10,
        request_policy: {
          upstream: { messages: { parameter_ranges: { max_tokens: { minimum } } } },
        },
      },
    ]);
    const deps = makeFakeDeps(fx.snap, makeConfig());
    const { quotes, usage } = observeBudget(deps, budget);
    const wire = observeWire(deps, primary);
    const res = await postBudgetRequest(deps, fx.rawKey, {
      model: "budget-model",
      max_tokens: 16_384,
      messages: [{ role: "user", content: "hi" }],
    });
    expect(res.status, await res.text()).toBe(200);
    expect(wire).toEqual(
      primary
        ? [
            ["18081", Number(budget)],
            ["18082", expected],
          ]
        : [["18082", expected]],
    );
    expect(quotes).toEqual([
      ["16384", "8192"],
      [
        primary ? null : String(Math.ceil(expected / Number(rate.denominator))),
        String(Math.ceil(expected / 2)),
      ],
    ]);
    expect(res.headers.get("x-gateway-clamped-max-tokens")).toBe(primary ? String(expected) : null);
    expect(usage).toEqual([{ input_tokens: "5", output_tokens: "5" }]);
  },
);

test.each([16_000, 20_000, 30_000])(
  "symptom: omission cannot use a provider floor of %i below the model ceiling",
  async (minimum) => {
    const fx = makeGatewayFixture({
      model: "budget-model",
      maxOutputTokens: 32_768,
      baseUrl: "http://127.0.0.1:18081",
      requestPolicy: { upstream: { messages: { parameter_ranges: { max_tokens: { minimum } } } } },
      customerRates: { output_tokens: one },
      supplierRates: { output_tokens: half },
    });
    for (const explicit of [null, minimum, minimum - 1]) {
      const deps = makeFakeDeps(fx.snap, makeConfig());
      const { quotes } = observeBudget(deps, 32_768n);
      const wire = observeWire(deps);
      const res = await postBudgetRequest(deps, fx.rawKey, {
        model: "budget-model",
        max_tokens: explicit,
        messages: [{ role: "user", content: "hi" }],
      });
      const valid = explicit !== minimum - 1;
      expect(res.status, await res.text()).toBe(valid ? 200 : 422);
      const bound = explicit ?? Math.max(16_384, minimum);
      expect(wire).toEqual(valid ? [["18081", bound]] : []);
      expect(quotes).toEqual(valid ? [[String(bound), String(Math.ceil(bound / 2))]] : []);
    }
  },
);

test.each(["max_tokens", "max_completion_tokens"] as const)(
  "symptom: the unused Chat alias prevents a wallet from reaching its actual $0 minimum",
  async (field) => {
    const other = field === "max_tokens" ? "max_completion_tokens" : "max_tokens";
    const fx = makeGatewayFixture({
      model: "budget-model",
      maxOutputTokens: 4096,
      provider: "openai",
      baseUrl: "http://127.0.0.1:18081",
      requestPolicy: {
        upstream: {
          chat: { parameter_ranges: { [field]: { minimum: 512 }, [other]: { minimum: 2048 } } },
        },
      },
      customerRates: { output_tokens: one },
      supplierRates: { output_tokens: half },
    });
    for (const bound of [1024, 4096]) {
      const deps = makeFakeDeps(fx.snap, makeConfig());
      observeBudget(deps, 1024n);
      const wire = observeWire(deps, false, true);
      const res = await postBudgetRequest(
        deps,
        fx.rawKey,
        {
          model: "budget-model",
          [field]: bound,
          messages: [{ role: "user", content: "hi" }],
        },
        "chat",
      );
      expect(res.status, await res.text()).toBe(200);
      expect(wire).toEqual([["18081", 1024]]);
      expect(res.headers.get("x-gateway-clamped-max-tokens")).toBe(bound > 1024 ? "1024" : null);
    }
  },
);

test.each([false, true])(
  "symptom: an unbounded WASM outbound shape gets authorized for a smaller cap (explicit: %s)",
  async (explicit) => {
    const price = { output_tokens: one };
    const result = await invokeInference(jsonBody, {
      modelMaxOutputTokens: 65_536,
      configOverrides: { defaultOmittedMaxOutputTokens: 16_384 },
      fields: explicit ? { max_tokens: 24_576 } : {},
      customerRates: price,
      supplierRates: price,
      wasmConfig: {
        base_dialect: "passthrough",
        usage_dialect: "openai",
        auth: { scheme: "none" },
        hooks: ["adapt_request"],
      },
      wasmRequestTransform: (body) => ({ messages: body.messages, vendorMaxOutput: 65_536 }),
    });
    expect(result.status).toBe(200);
    expect(result.dispatchedBodies.map((body) => JSON.parse(body).vendorMaxOutput)).toEqual([
      65_536,
    ]);
    expect(result.requestedCustomerAtoms).toBe("65536");
    expect(result.settledUsages).toEqual([{ input_tokens: "3", output_tokens: "2" }]);
  },
);

test.each([
  { trigger: "SUPPLIER", limit: undefined, expected: undefined, minimum: 0 },
  { trigger: "CUSTOMER", limit: 1000, expected: 1000, minimum: 0 },
  { trigger: "BOTH", limit: 1000, expected: undefined, minimum: 1001 },
  { trigger: "BOTH", limit: 1000, expected: 1000, minimum: 1000 },
  { trigger: "CUSTOMER", limit: 3000, expected: 2000, minimum: 0 },
] as const)(
  "symptom: an earlier clamp bypasses the backup's $trigger policy with ceiling $limit and floor $minimum",
  async (scenario) => {
    const { trigger, limit, expected } = scenario;
    const minimum = scenario.minimum;
    const fx = makeGatewayFixture({
      model: "budget-model",
      maxOutputTokens: 16384,
      baseUrl: "http://127.0.0.1:18081",
      customerRates: { output_tokens: one },
      supplierRates: { output_tokens: half },
    });
    const backup = addBackupChannel(fx.snap, fx.snap.channels.get(fx.channelId)!, {
      name: "ch2",
      base_url: "http://127.0.0.1:18082",
    });
    fx.snap.routesByModel.set("budget-model", [
      fx.route,
      {
        ...fx.route,
        id: crypto.randomUUID(),
        channel_id: backup,
        priority: 10,
        request_policy: {
          upstream: { messages: { parameter_ranges: { max_tokens: { minimum } } } },
        },
      },
    ]);
    fx.snap.requestReservationPolicy = {
      revision: 1,
      default_policy: { mode: "REGULAR", trigger: "CUSTOMER" },
      rules: [
        {
          id: crypto.randomUUID(),
          name: "backup",
          scope: { channel_id: backup },
          policy: {
            mode: "REGULAR",
            trigger,
            ...(limit !== undefined && { max_clamped_output_tokens: limit }),
          },
        },
      ],
    };
    const deps = makeFakeDeps(fx.snap, makeConfig());
    const sent = observeWire(deps, true);
    const { committed } = observeBudget(deps, 2000n);
    try {
      const res = await postBudgetRequest(deps, fx.rawKey, {
        model: "budget-model",
        max_tokens: 16384,
        messages: [{ role: "user", content: "hi" }],
      });
      expect(res.status, await res.text()).toBe(expected === undefined ? 402 : 200);
      expect(sent).toEqual(
        expected === undefined
          ? [["18081", 2000]]
          : [
              ["18081", 2000],
              ["18082", expected],
            ],
      );
      expect(committed).toEqual(expected === undefined ? [] : [backup]);
      expect(res.headers.get("x-gateway-clamped-max-tokens")).toBe(expected?.toString() ?? null);
    } finally {
      deps.transport.close();
      deps.state.close();
    }
  },
);

test("symptom: a discarded clamp from a rolled-back admission batch replaces the committed full quote in diagnostics", async () => {
  const model = "retry-reservation";
  const { snap, rawKey } = makeGatewayFixture({
    model,
    maxOutputTokens: 64,
    customerRates: { output_tokens: one },
    supplierRates: { output_tokens: half },
  });
  const deps = makeFakeDeps(snap, makeConfig({ minClampedOutputTokens: 8 }));
  const outbound = observeWire(deps);
  const records: unknown[] = [];
  Object.assign(deps.ledger, {
    async acquireHold(input: AcquireHoldInput) {
      expect(input.clamp_to_budget?.(18n)).toMatchObject({ clamped: true, output_bound: 18 });
      return {
        ok: true,
        replayed: false,
        request_id: input.request_id,
        wallet_id: "retry",
        held_atoms: input.customer_atoms,
        credit_atoms: "0",
        supplier_cell: 0,
      };
    },
    async commitTerminal(input: CommitTerminalInput) {
      records.push(input.diagnostics?.details.reservation_policy);
      return { ok: true, charge_id: "charge", supplier_cost_atoms: "3" };
    },
  });
  const response = await postBudgetRequest(deps, rawKey, {
    model,
    max_tokens: 64,
    messages: [{ role: "user", content: "hello" }],
  });
  expect(response.status, await response.text()).toBe(200);
  expect(outbound.map((entry) => entry[1])).toEqual([64]);
  expect(records).toMatchObject([
    {
      clamp_reasons: [],
      customer_quote: { amount_atoms: "64" },
      supplier_quote: { amount_atoms: "32" },
    },
  ]);
});
