import { expect, test } from "bun:test";
import { rmSync } from "node:fs";
import {
  createOutputBudgetClamper,
  quoteReservation,
  type ReservationPrice,
} from "@gateway/kernel";
import type { AcquireHoldInput } from "@gateway/ledger";
import { parseClientJson, explicitThinkingMinOutputTokens } from "@gateway/ai";
import {
  DEFAULT_MIN_CLAMPED_OUTPUT_TOKENS,
  DEFAULT_OMITTED_MAX_OUTPUT_TOKENS,
  loadConfigFromEnv,
} from "../config.ts";
import { routeEnforcesOutputBound, routeMinOutputTokens } from "../inference/output-clamping.ts";
import { usesSharedMessageConversion } from "../inference/provider-binding.ts";
import { sourceFrames } from "./conversation-moderation-fixture.ts";
import { makeConfig, makeFakeDeps } from "./proxy-fixture.ts";

import {
  addBackupChannel,
  makeGatewayFixture,
  okMessageJson,
  postBudgetRequest,
} from "./output-clamping-fixture.ts";

const minimaxCustomerRates = {
  input_tokens: { numerator: "640000000000000100", denominator: "1000000" },
  output_tokens: { numerator: "2480000000000000400", denominator: "1000000" },
};
const minimaxSupplierRates = {
  input_tokens: { numerator: "5000000000000000000", denominator: "1000000" },
  output_tokens: { numerator: "20000000000000000000", denominator: "1000000" },
};

test("createOutputBudgetClamper finds exact affordable bound for MiniMax-M4 and respects thinking budgets and thresholds", () => {
  const custPrice: ReservationPrice = {
    provider_id: "ch",
    id: "pv-c",
    currency: "USD",
    basis: "PROVIDER_USAGE",
    rates: minimaxCustomerRates,
    ceilings: { input_tokens: "357", output_tokens: "128000" },
  };
  const supPrice: ReservationPrice = {
    provider_id: "ch",
    id: "pv-s",
    currency: "CNY",
    basis: "PROVIDER_USAGE",
    rates: minimaxSupplierRates,
    ceilings: { input_tokens: "357", output_tokens: "128000" },
  };
  const quoteForBound = (bound: number) => ({
    customerAtoms: quoteReservation([custPrice], "USD", {}, bound === 0 ? "zero" : bound)
      .amount_atoms,
    supplierAtoms: quoteReservation([supPrice], "CNY", {}, bound === 0 ? "zero" : bound)
      .amount_atoms,
  });
  const full = quoteForBound(128_000);
  const clamp = createOutputBudgetClamper({
    requestedOutputBound: 128_000,
    minClampedOutputTokens: 512,
    originalSupplierAtoms: BigInt(full.supplierAtoms),
    quoteForBound,
  })!;

  const budget = 311223439999999931n;
  expect(quoteForBound(125401).customerAtoms).toBe("311222960000000051");
  expect(clamp(budget)).toEqual({
    clamped: true,
    output_bound: 125401,
    customer_atoms: quoteForBound(125401).customerAtoms,
    supplier_atoms: quoteForBound(125401).supplierAtoms,
  });
  expect(BigInt(quoteForBound(125401).customerAtoms)).toBeLessThanOrEqual(budget);
  expect(BigInt(quoteForBound(125402).customerAtoms)).toBeGreaterThan(budget);

  expect(clamp(BigInt(quoteForBound(210).customerAtoms))).toEqual({
    clamped: false,
    affordable_output_tokens: 210,
    requested_output_tokens: 128_000,
    minimum_atoms: "1498240000000001",
    minimum_output_tokens: 512,
    covers_input: true,
  });

  const thinkingClamp = createOutputBudgetClamper({
    requiredOutputTokens: explicitThinkingMinOutputTokens("messages", {
      max_tokens: 128_000,
      thinking: { type: "enabled", budget_tokens: 4096 },
    }),
    requestedOutputBound: 128_000,
    minClampedOutputTokens: 512,
    originalSupplierAtoms: BigInt(full.supplierAtoms),
    quoteForBound,
  })!;
  expect(thinkingClamp(BigInt(quoteForBound(4096).customerAtoms))).toEqual({
    clamped: false,
    affordable_output_tokens: 4096,
    requested_output_tokens: 128_000,
    minimum_atoms: "10389040000000002",
    minimum_output_tokens: 4097,
    covers_input: true,
  });
  expect(thinkingClamp(BigInt(quoteForBound(4097).customerAtoms))).toMatchObject({
    clamped: true,
    output_bound: 4097,
  });

  const geminiThinkingClamp = createOutputBudgetClamper({
    requiredOutputTokens: explicitThinkingMinOutputTokens("gemini", {
      generationConfig: { thinkingConfig: { thinkingBudget: 2048 } },
    }),
    requestedOutputBound: 16_384,
    minClampedOutputTokens: 512,
    originalSupplierAtoms: BigInt(quoteForBound(16_384).supplierAtoms),
    quoteForBound,
  })!;
  expect(geminiThinkingClamp(BigInt(quoteForBound(2048).customerAtoms))).toEqual({
    clamped: false,
    affordable_output_tokens: 2048,
    requested_output_tokens: 16_384,
    minimum_atoms: "5310000000000001",
    minimum_output_tokens: 2049,
    covers_input: true,
  });

  const inputClamp = createOutputBudgetClamper({
    requestedOutputBound: 1000,
    minClampedOutputTokens: 512,
    originalSupplierAtoms: 7000n,
    quoteForBound: (bound) => ({
      customerAtoms: String(5000n + BigInt(bound) * 10n),
      supplierAtoms: String(2000n + BigInt(bound) * 5n),
    }),
  })!;
  expect(inputClamp(4000n)).toEqual({
    clamped: false,
    affordable_output_tokens: 0,
    requested_output_tokens: 1000,
    minimum_atoms: "10120",
    minimum_output_tokens: 512,
    covers_input: false,
  });

  const singleBoundNoInput = createOutputBudgetClamper({
    requestedOutputBound: 1,
    minClampedOutputTokens: 512,
    originalSupplierAtoms: 5n,
    quoteForBound: (b) => ({
      customerAtoms: String(BigInt(b) * 10n),
      supplierAtoms: String(BigInt(b) * 5n),
    }),
  })!;
  expect(singleBoundNoInput(5n)).toMatchObject({
    clamped: false,
    affordable_output_tokens: 0,
    covers_input: true,
  });

  const singleBoundWithInput = createOutputBudgetClamper({
    requestedOutputBound: 1,
    minClampedOutputTokens: 512,
    originalSupplierAtoms: 505n,
    quoteForBound: (b) => ({
      customerAtoms: String(1000n + BigInt(b) * 10n),
      supplierAtoms: String(500n + BigInt(b) * 5n),
    }),
  })!;
  expect(singleBoundWithInput(500n)).toMatchObject({
    clamped: false,
    affordable_output_tokens: 0,
    covers_input: false,
  });

  const quantizedSmallQuote = createOutputBudgetClamper({
    requestedOutputBound: 1000,
    minClampedOutputTokens: 512,
    originalSupplierAtoms: 200n,
    quoteForBound: (b) => ({
      customerAtoms: String(BigInt(Math.ceil(b * 0.4))),
      supplierAtoms: String(BigInt(Math.ceil(b * 0.2))),
    }),
  })!;
  expect(quantizedSmallQuote(0n)).toMatchObject({
    clamped: false,
    affordable_output_tokens: 0,
    covers_input: true,
  });
});

test("explicitThinkingMinOutputTokens ignores extended literals, MAX_SAFE_INTEGER, and dual keys; routeMinOutputTokens enforces budget reasoning and parameter_ranges minimums", () => {
  const extendedMessages = parseClientJson(
    '{"thinking":{"type":"enabled","budget_tokens":1000.00000000000000001}}',
    true,
  ) as Record<string, unknown>;
  expect(explicitThinkingMinOutputTokens("messages", extendedMessages)).toBe(0);
  expect(
    explicitThinkingMinOutputTokens("messages", {
      thinking: { type: "enabled", budget_tokens: Number.MAX_SAFE_INTEGER },
    }),
  ).toBe(0);
  expect(
    explicitThinkingMinOutputTokens("gemini", {
      generationConfig: { thinkingConfig: { thinkingBudget: 1024 } },
      generation_config: { thinking_config: { thinking_budget: 2048 } },
    }),
  ).toBe(0);
  expect(
    explicitThinkingMinOutputTokens("gemini", {
      generationConfig: { thinkingConfig: { thinkingBudget: 1024, thinking_budget: 2048 } },
    }),
  ).toBe(0);

  const fx = makeGatewayFixture({
    model: "gemini-2.5-flash-lite",
    maxOutputTokens: 16_384,
    provider: "gemini",
    customerRates: { output_tokens: { numerator: "1", denominator: "1" } },
    supplierRates: { output_tokens: { numerator: "1", denominator: "2" } },
  });
  const channel = fx.snap.channels.get(fx.channelId)!;
  expect(
    routeMinOutputTokens(fx.snap, channel, fx.route, "chat", false, { reasoning_effort: "low" }),
  ).toBe(513);
  expect(routeMinOutputTokens(fx.snap, channel, fx.route, "chat", false, {})).toBe(0);
  const rangedRoute = {
    ...fx.route,
    request_policy: {
      upstream: {
        gemini: { parameter_ranges: { "generationConfig.maxOutputTokens": { minimum: 1024 } } },
      },
    },
  };
  expect(routeMinOutputTokens(fx.snap, channel, rangedRoute, "chat", false, {})).toBe(1024);

  const malformedRoute = {
    ...fx.route,
    adapter_overrides: {
      pricing_attribute_paths: { voice: "__proto__.bad" },
    },
  };
  expect(usesSharedMessageConversion(fx.snap, channel, malformedRoute, "chat", false)).toBe(false);
  expect(routeEnforcesOutputBound(fx.snap, channel, malformedRoute, "chat", false)).toBe(false);
  expect(routeEnforcesOutputBound(fx.snap, channel, malformedRoute, "embeddings", false)).toBe(
    false,
  );
  expect(routeMinOutputTokens(fx.snap, channel, malformedRoute, "chat", false, {})).toBe(0);
  expect(routeMinOutputTokens(fx.snap, channel, malformedRoute, "embeddings", false, {})).toBe(0);
});

test.each([
  { label: "unary", stream: false, fast: true },
  { label: "buffered-sse", stream: true, fast: true },
  { label: "live-sse", stream: true, fast: false },
])(
  "Gateway clamps upstream max_tokens, emits x-gateway-clamped-max-tokens, and counts metric when ledger clamps hold ($label)",
  async ({ stream, fast }) => {
    const fx = makeGatewayFixture({
      model: "MiniMax-M4",
      maxOutputTokens: 128_000,
      supplierCurrency: "CNY",
      customerRates: minimaxCustomerRates,
      supplierRates: minimaxSupplierRates,
    });
    for (const id of [fx.custPriceId, fx.supPriceId])
      fx.snap.prices.get(id)!.ceilings.input_tokens = "128";
    const deps = makeFakeDeps(fx.snap, makeConfig());
    const dispatched: string[] = [];
    const upstreamBody = stream
      ? sourceFrames([
          {
            type: "message_start",
            message: {
              id: "msg_1",
              type: "message",
              role: "assistant",
              model: "MiniMax-M4",
              content: [],
              usage: { input_tokens: 10, output_tokens: 0 },
            },
          },
          { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
          { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } },
          { type: "content_block_stop", index: 0 },
          {
            type: "message_delta",
            delta: { stop_reason: "end_turn" },
            usage: { output_tokens: 5 },
          },
          { type: "message_stop" },
        ])
      : JSON.stringify({
          id: "msg_1",
          type: "message",
          role: "assistant",
          model: "MiniMax-M4",
          content: [{ type: "text", text: "ok" }],
          stop_reason: "end_turn",
          usage: { input_tokens: 10, output_tokens: 5 },
        });
    const fetchFast = async (_url: URL, init: { body?: BodyInit | null | undefined }) => {
      dispatched.push(
        typeof init.body === "string"
          ? init.body
          : init.body instanceof Uint8Array
            ? new TextDecoder().decode(init.body)
            : "",
      );
      if (!fast) {
        const bytes = new TextEncoder().encode(upstreamBody);
        const readable = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(bytes);
            controller.close();
          },
        });
        return {
          fast: false as const,
          response: new Response(readable, {
            status: 200,
            headers: { "content-type": "text/event-stream" },
          }),
        };
      }
      return {
        fast: true as const,
        status: 200,
        contentType: stream ? "text/event-stream" : "application/json",
        headers: { "content-type": stream ? "text/event-stream" : "application/json" },
        body: new TextEncoder().encode(upstreamBody),
      };
    };
    deps.transport.prepareDispatch = async (url) => ({
      fetchFast: (init) => fetchFast(url, init),
      release() {},
    });
    deps.transport.fetchFast = fetchFast;
    let settled = false;
    deps.ledger = {
      async acquireHold(input: AcquireHoldInput) {
        const clamped = input.clamp_to_budget?.(311223439999999931n);
        if (!clamped || !clamped.clamped) {
          return { ok: false, code: "insufficient_balance", message: "insufficient" };
        }
        return {
          ok: true,
          replayed: false,
          request_id: input.request_id,
          wallet_id: "w-1",
          held_atoms: clamped.customer_atoms,
          credit_atoms: "0",
          supplier_cell: 0,
          effective_output_bound: clamped.output_bound,
        };
      },
      async commitTerminal() {
        settled = true;
        return { ok: true, charge_id: "c-1", supplier_cost_atoms: "10" };
      },
      async releaseHold() {},
      async markUnknown() {},
    } as unknown as typeof deps.ledger;

    const response = await postBudgetRequest(deps, fx.rawKey, {
      model: "MiniMax-M4",
      max_tokens: 128_000,
      stream,
      messages: [{ role: "user", content: "Hi" }],
    });
    const text = await response.text();
    expect(response.status, text).toBe(200);
    expect(response.headers.get("x-gateway-clamped-max-tokens")).toBe("125460");
    expect(dispatched).toHaveLength(1);
    expect(JSON.parse(dispatched[0]!).max_tokens).toBe(125460);
    expect(settled).toBe(true);
    expect(deps.metrics.reservationOutputClampsTotal).toBe(1);
  },
);

test("symptom: failover from clamped enforcing route to non-enforcing passthrough backup must re-quote full outputBound and never emit false clamp header", async () => {
  for (const backupFits of [false, true]) {
    const fx = makeGatewayFixture({
      model: "demo-model",
      maxOutputTokens: 16_384,
      baseUrl: "http://127.0.0.1:18081",
      customerRates: {
        input_tokens: { numerator: "0", denominator: "1" },
        output_tokens: { numerator: "1", denominator: "1" },
      },
      supplierRates: {
        input_tokens: { numerator: "0", denominator: "1" },
        output_tokens: { numerator: "1", denominator: "2" },
      },
    });
    const passPluginId = crypto.randomUUID();
    fx.snap.plugins.set(passPluginId, {
      id: passPluginId,
      name: "custom-pass",
      version: "1.0.0",
      capability: "PROVIDER",
      kind: "DECLARATIVE",
      builtin: false,
      digest: "pass-digest",
      wasm_bytes: null,
      webhook_config: null,
      provider_config: {
        base_dialect: "passthrough",
        usage_dialect: "anthropic",
        auth: { scheme: "none" },
        endpoints: { default: { path: "/v1/custom" } },
      },
      signature: null,
      signing_key_id: null,
      manifest: {},
      enabled: true,
    });
    const ch2 = addBackupChannel(fx.snap, fx.snap.channels.get(fx.channelId)!, {
      name: "ch-pass",
      base_url: "http://127.0.0.1:18082",
      adapter_version_id: passPluginId,
    });
    const r2 = { ...fx.route, id: crypto.randomUUID(), channel_id: ch2, priority: 10 };
    fx.snap.routesByModel.set("demo-model", [fx.route, r2]);
    expect(
      routeEnforcesOutputBound(
        fx.snap,
        fx.snap.channels.get(fx.channelId)!,
        fx.route,
        "messages",
        false,
      ),
    ).toBe(true);
    expect(
      routeEnforcesOutputBound(fx.snap, fx.snap.channels.get(ch2)!, r2, "messages", false),
    ).toBe(false);

    const deps = makeFakeDeps(fx.snap, makeConfig());
    const switchCalls: { required?: string; hasClamp: boolean }[] = [];
    const fetchFast = async (url: URL) =>
      url.port === "18081"
        ? {
            fast: true as const,
            status: 503,
            contentType: "application/json",
            headers: { "content-type": "application/json" },
            body: new TextEncoder().encode(JSON.stringify({ error: { message: "overloaded" } })),
          }
        : okMessageJson("msg_2", "demo-model", 5, 10);
    deps.transport.prepareDispatch = async (url) => ({
      fetchFast: () => fetchFast(url),
      release() {},
    });
    deps.transport.fetchFast = (url) => fetchFast(url);
    deps.ledger = {
      async acquireHold(input: AcquireHoldInput) {
        const clamped = input.clamp_to_budget?.(2000n);
        if (!clamped || !clamped.clamped) {
          return { ok: false, code: "insufficient_balance", message: "insufficient" };
        }
        return {
          ok: true,
          replayed: false,
          request_id: input.request_id,
          wallet_id: "w-1",
          held_atoms: clamped.customer_atoms,
          credit_atoms: "0",
          supplier_cell: 0,
          effective_output_bound: clamped.output_bound,
        };
      },
      async switchSupplierAttempt(input: {
        required_customer_atoms?: string;
        clamp_to_budget?: unknown;
      }) {
        switchCalls.push({
          ...(input.required_customer_atoms !== undefined
            ? { required: input.required_customer_atoms }
            : {}),
          hasClamp: input.clamp_to_budget !== undefined,
        });
        if (!backupFits) {
          return {
            ok: false,
            code: "insufficient_balance",
            message: "Insufficient balance for fallback route top-up",
          };
        }
        return { ok: true, next_cell: 0, held_atoms: input.required_customer_atoms ?? "16384" };
      },
      async commitTerminal() {
        return { ok: true, charge_id: "c-2", supplier_cost_atoms: "5" };
      },
      async releaseHold() {},
      async markUnknown() {},
    } as unknown as typeof deps.ledger;

    const res = await postBudgetRequest(deps, fx.rawKey, {
      model: "demo-model",
      max_tokens: 16_384,
      messages: [{ role: "user", content: "hi" }],
    });
    expect(switchCalls).toEqual([{ required: "16384", hasClamp: false }]);
    if (!backupFits) {
      expect(res.status).toBe(402);
    } else {
      expect(res.status).toBe(200);
      expect(res.headers.get("x-gateway-clamped-max-tokens")).toBeNull();
    }
  }
});

test("symptom: post-clamp prepareForReservation failure falls back cleanly without counting clamp metric, and MIN_CLAMPED_OUTPUT_TOKENS=0 disables clamping", async () => {
  const fx = makeGatewayFixture({
    model: "demo-fallback",
    maxOutputTokens: 16_384,
    baseUrl: "http://127.0.0.1:18091",
    requestPolicy: {
      upstream: {
        messages: {
          parameter_ranges: { max_tokens: { minimum: 1024 } },
        },
      },
    },
    customerRates: { output_tokens: { numerator: "1", denominator: "1" } },
    supplierRates: { output_tokens: { numerator: "1", denominator: "2" } },
  });
  const ch2 = addBackupChannel(fx.snap, fx.snap.channels.get(fx.channelId)!, {
    name: "ch-anth-2",
    base_url: "http://127.0.0.1:18092",
  });
  const r2 = {
    ...fx.route,
    id: crypto.randomUUID(),
    channel_id: ch2,
    priority: 10,
    request_policy: {},
  };
  fx.snap.routesByModel.set("demo-fallback", [fx.route, r2]);

  const deps = makeFakeDeps(fx.snap, makeConfig());
  const switchOutcomes: string[] = [];
  const fetchFast = async () => okMessageJson("msg_3", "demo-fallback");
  deps.transport.prepareDispatch = async () => ({ fetchFast, release() {} });
  deps.transport.fetchFast = fetchFast;
  deps.ledger = {
    async acquireHold(input: AcquireHoldInput) {
      return {
        ok: true,
        replayed: false,
        request_id: input.request_id,
        wallet_id: "w-1",
        held_atoms: "600",
        credit_atoms: "0",
        supplier_cell: 0,
        effective_output_bound: 600,
      };
    },
    async switchSupplierAttempt(input: { failed_outcome: string }) {
      switchOutcomes.push(input.failed_outcome);
      return { ok: true, next_cell: 0, held_atoms: "16384" };
    },
    async commitTerminal() {
      return { ok: true, charge_id: "c-3", supplier_cost_atoms: "5" };
    },
    async releaseHold() {},
    async markUnknown() {},
  } as unknown as typeof deps.ledger;

  const res = await postBudgetRequest(deps, fx.rawKey, {
    model: "demo-fallback",
    max_tokens: 16_384,
    messages: [{ role: "user", content: "hi" }],
  });
  expect(res.status).toBe(200);
  expect(switchOutcomes).toEqual(["FAILED"]);
  expect(deps.metrics.reservationOutputClampsTotal).toBe(0);

  const disabledDeps = makeFakeDeps(fx.snap, makeConfig({ minClampedOutputTokens: 0 }));
  disabledDeps.transport.prepareDispatch = async () => ({ fetchFast, release() {} });
  let receivedClamp = false;
  disabledDeps.ledger = {
    async acquireHold(input: AcquireHoldInput) {
      receivedClamp = input.clamp_to_budget !== undefined;
      return { ok: false, code: "insufficient_balance", message: "Insufficient wallet balance" };
    },
    async releaseHold() {},
    async markUnknown() {},
  } as unknown as typeof disabledDeps.ledger;
  const disabledRes = await postBudgetRequest(disabledDeps, fx.rawKey, {
    model: "demo-fallback",
    max_tokens: 16_384,
    messages: [{ role: "user", content: "hi" }],
  });
  expect(disabledRes.status).toBe(402);
  expect(receivedClamp).toBe(false);
  expect(disabledRes.headers.get("x-gateway-clamped-max-tokens")).toBeNull();
});

test("loadConfigFromEnv parses DEFAULT_OMITTED_MAX_OUTPUT_TOKENS and MIN_CLAMPED_OUTPUT_TOKENS with zero opt-out", async () => {
  const dir = `/tmp/stg-cfg-clamp-${crypto.randomUUID()}`;
  const authFile = `${dir}/auth.json`;
  const tokenHash = new Bun.CryptoHasher("sha256").update("a".repeat(48)).digest("hex");
  await Bun.write(
    authFile,
    JSON.stringify([{ id: "t1", token_sha256: tokenHash, roles: ["ops"] }]),
  );
  try {
    const baseEnv = {
      DATABASE_URL: "postgres://u:p@127.0.0.1:5432/db",
      KEY_PEPPER: "pepper-0123456789abcdef",
      ENCRYPTION_KEY: "ab".repeat(32),
      INTERNAL_AUTH_FILE: authFile,
    };
    const defaults = loadConfigFromEnv(baseEnv, []);
    expect(defaults.defaultOmittedMaxOutputTokens).toBe(DEFAULT_OMITTED_MAX_OUTPUT_TOKENS);
    expect(defaults.minClampedOutputTokens).toBe(DEFAULT_MIN_CLAMPED_OUTPUT_TOKENS);

    const disabled = loadConfigFromEnv(
      {
        ...baseEnv,
        DEFAULT_OMITTED_MAX_OUTPUT_TOKENS: "0",
        MIN_CLAMPED_OUTPUT_TOKENS: "0",
      },
      [],
    );
    expect(disabled.defaultOmittedMaxOutputTokens).toBe(0);
    expect(disabled.minClampedOutputTokens).toBe(0);

    expect(() =>
      loadConfigFromEnv({ ...baseEnv, DEFAULT_OMITTED_MAX_OUTPUT_TOKENS: "-1" }, []),
    ).toThrow("DEFAULT_OMITTED_MAX_OUTPUT_TOKENS");
    expect(() => loadConfigFromEnv({ ...baseEnv, MIN_CLAMPED_OUTPUT_TOKENS: "abc" }, [])).toThrow(
      "MIN_CLAMPED_OUTPUT_TOKENS",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test.each([
  { name: "fractional output rounds unequally", input: 0n, rate: 3n, budget: 0n, fits: true },
  {
    name: "equal adjacent quotes hide the fixed input cost",
    input: 5n,
    rate: 1n,
    budget: 4n,
    fits: false,
  },
  { name: "the fixed input cost fits exactly", input: 5n, rate: 1n, budget: 5n, fits: true },
])(
  "symptom: request affordability before output is inferred from rounded output quotes ($name)",
  ({ input, rate, budget, fits }) => {
    const quote = (output: number) => {
      const weighted = BigInt(output) * rate;
      return { customerAtoms: String(input + (weighted + 1n) / 2n), supplierAtoms: String(output) };
    };
    const clamp = createOutputBudgetClamper({
      requestedOutputBound: 10,
      minClampedOutputTokens: 2,
      originalSupplierAtoms: 10n,
      quoteForBound: quote,
    });
    expect(clamp?.(budget)).toMatchObject({
      clamped: false,
      affordable_output_tokens: 0,
      covers_input: fits,
    });
  },
);

test.each(["customer", "supplier"])(
  "symptom: Gateway dispatches without a ceiling for priced %s input",
  async (side) => {
    const fx = makeGatewayFixture({
      model: "MiniMax-M4",
      maxOutputTokens: 128_000,
      supplierCurrency: "CNY",
      customerRates: minimaxCustomerRates,
      supplierRates: minimaxSupplierRates,
    });
    for (const id of [fx.custPriceId, fx.supPriceId])
      fx.snap.prices.get(id)!.ceilings.input_tokens = "128";
    delete fx.snap.prices.get(side === "customer" ? fx.custPriceId : fx.supPriceId)!.ceilings
      .input_tokens;
    const deps = makeFakeDeps(fx.snap, makeConfig());
    const response = await postBudgetRequest(deps, fx.rawKey, {
      model: "MiniMax-M4",
      max_tokens: 128_000,
      messages: [{ role: "user", content: "Hi" }],
    });
    expect(await response.text()).toContain("invalid_tariff");
  },
);
