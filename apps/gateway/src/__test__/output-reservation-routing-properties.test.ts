import { expect, test } from "bun:test";
import type { AcquireHoldInput, SwitchSupplierInput } from "@gateway/ledger";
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
    async commitTerminal(input: { usage: Record<string, unknown> }) {
      usage.push(input.usage);
      return { ok: true, charge_id: "test-charge", supplier_cost_atoms: "3" };
    },
  });
  return { quotes, usage };
}

function observeWire(deps: ReturnType<typeof makeFakeDeps>, primaryFails = false, chat = false) {
  const outbound: [string, number][] = [];
  const send = async (url: URL, request: Parameters<typeof deps.transport.fetchFast>[1]) => {
    const body = JSON.parse(String(request.body)) as Record<string, number>;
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
