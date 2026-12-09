import { test, expect } from "bun:test";
import { SmartRouter } from "@gateway/runtime";
import {
  addBackupChannel,
  makeGatewayFixture,
  postBudgetRequest,
} from "./output-clamping-fixture.ts";
import { makeFakeDeps, makeConfig } from "./proxy-fixture.ts";

const rate = (numerator: number, denominator = 1) => ({
  numerator: String(numerator),
  denominator: String(denominator),
});
const json = (body: unknown, status = 200) => ({
  fast: true as const,
  status,
  contentType: "application/json",
  headers: { "content-type": "application/json" },
  body: new TextEncoder().encode(JSON.stringify(body)),
});
const sse = (wire: string) => ({
  fast: true as const,
  status: 200,
  contentType: "text/event-stream",
  headers: { "content-type": "text/event-stream" },
  body: new TextEncoder().encode(wire),
});
function fixture() {
  const fx = makeGatewayFixture({
    model: "behavior-review",
    maxOutputTokens: 1024,
    provider: "openai",
    baseUrl: "http://127.0.0.1:18081",
    customerRates: { output_tokens: rate(1, 100) },
    supplierRates: { output_tokens: rate(1, 200) },
  });
  const backup = addBackupChannel(fx.snap, fx.snap.channels.get(fx.channelId)!, {
    name: "backup",
    base_url: "http://127.0.0.1:18082",
  });
  return {
    fx,
    backupRoute: { ...fx.route, id: crypto.randomUUID(), channel_id: backup, priority: 10 },
  };
}

function routingDependencies(
  snap: ReturnType<typeof makeGatewayFixture>["snap"],
  config = makeConfig(),
) {
  const deps = makeFakeDeps(snap, config);
  deps.ledger.acquireHold = async (input) => ({
    ok: true,
    replayed: false,
    request_id: input.request_id,
    wallet_id: "wallet",
    held_atoms: input.customer_atoms,
    credit_atoms: "0",
    supplier_cell: 0,
  });
  deps.ledger.switchSupplierAttempt = async () => ({ ok: true, next_cell: 0, held_atoms: "150" });
  deps.ledger.commitTerminal = async () => ({
    ok: true,
    replayed: false,
    outcome: "SETTLED",
    charge_id: "charge",
    customer_atoms: "1",
    funded_atoms: "1",
    debt_atoms: "0",
    supplier_cost_atoms: "1",
  });
  deps.ledger.releaseHold = async () => true;
  deps.ledger.markUnknown = async () => true;
  deps.transport.prepareDispatch = async (url) => ({
    fetchFast: (outbound) => deps.transport.fetchFast(url, outbound, true),
    release() {},
  });
  return deps;
}

test.each([128n, 1024n])("clamped fallback should check margin at wallet %s", async (budget) => {
  const { fx, backupRoute } = fixture();
  const backupCustomer = crypto.randomUUID();
  const backupSupplier = crypto.randomUUID();
  fx.snap.prices.set(backupCustomer, {
    ...fx.snap.prices.get(fx.custPriceId)!,
    id: backupCustomer,
    rates: { output_tokens: rate(2) },
  });
  fx.snap.prices.set(backupSupplier, {
    ...fx.snap.prices.get(fx.supPriceId)!,
    id: backupSupplier,
    rates: { input_tokens: rate(200), output_tokens: rate(1) },
    ceilings: { input_tokens: "1", output_tokens: "1024" },
  });
  fx.snap.routesByModel.set("behavior-review", [
    fx.route,
    { ...backupRoute, billing_price_id: backupCustomer, cost_version_id: backupSupplier },
  ]);
  const deps = routingDependencies(fx.snap, makeConfig({ minClampedOutputTokens: 64 }));
  const wire: [string, number][] = [];
  deps.ledger.switchSupplierAttempt = async (input) => {
    const clamp = input.clamp_to_budget?.(budget);
    if (!clamp?.clamped) throw new Error("Fixture expected a clamped quote");
    return {
      ok: true,
      next_cell: 0,
      held_atoms: clamp.customer_atoms,
      effective_output_bound: clamp.output_bound,
    };
  };
  deps.transport.fetchFast = async (url, outbound) => {
    const body = JSON.parse(String(outbound.body));
    const max = body.max_completion_tokens ?? body.max_tokens;
    wire.push([url.port, max]);
    if (url.port === "18081") return json({ error: { message: "overloaded" } }, 503);
    return json({
      id: "backup",
      model: "behavior-review",
      choices: [{ message: { role: "assistant", content: "worked" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 1, completion_tokens: max },
    });
  };
  const response = await postBudgetRequest(
    deps,
    fx.rawKey,
    { model: "behavior-review", max_tokens: 1024, messages: [{ role: "user", content: "hi" }] },
    "chat",
  );
  expect(response.status).toBe(budget === 128n ? 503 : 200);
  const backupCalls = wire.filter(([port]) => port === "18082");
  expect(backupCalls).toEqual(budget === 128n ? [] : [["18082", 512]]);
});

test.each(["sse", "http-with-header", "http-zero-delay", "http-without-header"])(
  "known %s rate limit should retry the cache-affinity channel",
  async (mode) => {
    const { fx, backupRoute } = fixture();
    const primaryCost = fx.snap.prices.get(fx.supPriceId)!;
    const backupCostId = crypto.randomUUID();
    fx.snap.prices.set(backupCostId, {
      ...primaryCost,
      id: backupCostId,
      rates: { ...primaryCost.rates },
      ceilings: { ...primaryCost.ceilings },
    });
    primaryCost.rates.cached_input_tokens = rate(1, 200);
    primaryCost.ceilings.cached_input_tokens = "1024";
    const primary = {
      ...fx.route,
      retry_policy: {
        cache_429_in_place_retry: { enabled: true, min_input_tokens: 0, max_wait_ms: 1000 },
      },
      adapter_overrides: {
        error_rules: [
          {
            path: "error.code",
            equals: "known_rate_limit",
            when_http_status: [200, 429],
            retry_kind: "rate_limit" as const,
            execution: "NOT_EXECUTED" as const,
            retry_after_path: "error.retry_after",
          },
        ],
      },
    };
    fx.snap.routesByModel.set("behavior-review", [
      primary,
      { ...backupRoute, cost_version_id: backupCostId },
    ]);
    const deps = routingDependencies(fx.snap);
    const ports: string[] = [];
    deps.transport.fetchFast = async (url) => {
      ports.push(url.port);
      if (ports.length === 1 && mode !== "sse") {
        const reject = json({ error: { code: "known_rate_limit" } }, 429);
        if (mode === "http-with-header" || mode === "http-zero-delay") {
          reject.headers = {
            ...reject.headers,
            "retry-after": mode === "http-zero-delay" ? "0" : "0.2",
          } as typeof reject.headers;
        }
        return reject;
      }
      if (ports.length === 1)
        return sse('data: {"error":{"code":"known_rate_limit","retry_after":0.2}}\n\n');
      const streamEvent = {
        id: "result",
        model: "behavior-review",
        choices: [{ index: 0, delta: { content: "worked" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      };
      return sse("data: " + JSON.stringify(streamEvent) + "\n\ndata: [DONE]\n\n");
    };
    const response = await postBudgetRequest(
      deps,
      fx.rawKey,
      {
        model: "behavior-review",
        stream: true,
        session_id: "warm",
        max_tokens: 1024,
        messages: [{ role: "user", content: "hi" }],
      },
      "chat",
    );
    const wire = await response.text();
    expect(response.status).toBe(200);
    expect(wire).toContain("worked");
    expect(ports).toEqual(["18081", "18081"]);
  },
);

test.each([
  ["hi", true],
  ["你".repeat(48), false],
] as const)(
  "UNKNOWN retry token ceiling uses the model input estimate",
  async (content, mayRetry) => {
    const { fx, backupRoute } = fixture();
    const customer = fx.snap.prices.get(fx.custPriceId)!;
    const supplier = fx.snap.prices.get(fx.supPriceId)!;
    customer.rates.input_tokens = rate(2);
    supplier.rates.input_tokens = rate(1);
    customer.ceilings.input_tokens = supplier.ceilings.input_tokens = "2048";
    const primary = {
      ...fx.route,
      retry_policy: {
        retry_on_ambiguous: true,
        ambiguous_retry_max_input_tokens: 16,
      },
    };
    fx.snap.routesByModel.set("behavior-review", [primary, backupRoute]);
    const deps = routingDependencies(fx.snap);
    const ports: string[] = [];
    const outcomes: string[] = [];
    deps.ledger.switchSupplierAttempt = async (input) => {
      outcomes.push(input.failed_outcome);
      return { ok: true, next_cell: 0, held_atoms: "150" };
    };
    deps.transport.fetchFast = async (url) => {
      ports.push(url.port);
      if (ports.length === 1) throw new Error("upstream disconnected after send");
      return json({
        id: "backup",
        model: "behavior-review",
        choices: [{ message: { role: "assistant", content: "worked" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 1, completion_tokens: 1 },
      });
    };
    const response = await postBudgetRequest(
      deps,
      fx.rawKey,
      { model: "behavior-review", messages: [{ role: "user", content }] },
      "chat",
    );
    expect(response.status).toBe(mayRetry ? 200 : 502);
    expect(ports).toEqual(mayRetry ? ["18081", "18082"] : ["18081"]);
    expect(outcomes).toEqual(mayRetry ? ["UNKNOWN"] : []);
  },
);

test.each([
  ["1", true],
  ["1.0", true],
  ["10e-1", true],
  ["0.999999999999999999", false],
  ["1.000000000000000001", false],
  ['"1"', false],
] as const)(
  "property: numeric provider error %s only authorizes a backup when exact",
  async (code, exact) => {
    for (const status of [200, 503]) {
      const { fx, backupRoute } = fixture();
      fx.snap.routesByModel.set("behavior-review", [
        {
          ...fx.route,
          adapter_overrides: {
            reconciliation_evidence_required: true,
            error_rules: [
              {
                path: "error.code",
                equals: 1,
                when_http_status: [200, 503],
                retry_kind: "retryable",
                execution: "NOT_EXECUTED",
              },
            ],
          },
        },
        backupRoute,
      ]);
      const deps = routingDependencies(fx.snap);
      const ports: string[] = [];
      const outcomes: string[] = [];
      let settlements = 0;
      let unknown = 0;
      const commit = deps.ledger.commitTerminal;
      deps.ledger.commitTerminal = async (input) => {
        settlements++;
        return commit(input);
      };
      deps.ledger.markUnknown = async () => {
        unknown++;
        return true;
      };
      deps.ledger.switchSupplierAttempt = async (input) => {
        outcomes.push(input.failed_outcome);
        return { ok: true, next_cell: 0, held_atoms: "150" };
      };
      deps.transport.fetchFast = async (url) => {
        ports.push(url.port);
        if (url.port === "18081") {
          return {
            ...json(null, status),
            body: new TextEncoder().encode(`{"error":{"code":${code}}}`),
          };
        }
        return json({
          id: "backup",
          model: "behavior-review",
          choices: [{ message: { role: "assistant", content: "worked" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 1, completion_tokens: 1 },
        });
      };
      const response = await postBudgetRequest(
        deps,
        fx.rawKey,
        { model: "behavior-review", messages: [{ role: "user", content: "hi" }] },
        "chat",
      );
      expect(response.status, `upstream status ${status}`).toBe(exact ? 200 : 502);
      expect(ports).toEqual(exact ? ["18081", "18082"] : ["18081"]);
      expect(outcomes).toEqual(exact ? ["FAILED"] : []);
      expect({ settlements, unknown }).toEqual(
        exact ? { settlements: 1, unknown: 0 } : { settlements: 0, unknown: 1 },
      );
    }
  },
);

test.each([500, 1350])("backup latency %s must honor the primary 1000ms total", async (latency) => {
  const { fx, backupRoute } = fixture();
  fx.snap.routesByModel.set("behavior-review", [
    { ...fx.route, retry_policy: { total_first_content_budget_ms: 1000 } },
    { ...backupRoute, retry_policy: { total_first_content_budget_ms: 4000 } },
  ]);
  const deps = routingDependencies(fx.snap);
  const ports: string[] = [];
  deps.transport.fetchFast = async (url, outbound) => {
    ports.push(url.port);
    if (ports.length === 1) return json({ error: { message: "overloaded" } }, 503);
    await new Promise<void>((resolve, reject) => {
      const cleanup = outbound.onCancelRegister?.((reason) => {
        clearTimeout(timer);
        reject(reason);
      });
      const timer = setTimeout(() => {
        cleanup?.();
        resolve();
      }, latency);
    });
    return json({
      id: "backup",
      model: "behavior-review",
      choices: [{ message: { role: "assistant", content: "worked" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 1, completion_tokens: 1 },
    });
  };
  const response = await postBudgetRequest(
    deps,
    fx.rawKey,
    { model: "behavior-review", messages: [{ role: "user", content: "hi" }] },
    "chat",
  );
  expect(ports).toEqual(["18081", "18082"]);
  expect(response.status).toBe(latency > 1000 ? 504 : 200);
});

test.each(["insufficient_balance", "key_spend_limit_exceeded"] as const)(
  "a held half-open probe can be acquired again after %s",
  async (code) => {
    const { fx } = fixture();
    const deps = routingDependencies(fx.snap);
    let clock = 0;
    deps.router = new SmartRouter({ failureThreshold: 1, baseOpenMs: 50, now: () => clock });
    deps.router.recordFailure(fx.channelId, "retryable");
    const opensAt = deps.router.snapshotChannelById(fx.channelId)?.open_remaining_ms;
    expect(opensAt).toBeGreaterThan(0);
    clock += opensAt!;
    let funded = false;
    let upstreamCalls = 0;
    deps.ledger.acquireHold = async (input) =>
      funded
        ? {
            ok: true,
            replayed: false,
            request_id: input.request_id,
            wallet_id: "wallet",
            held_atoms: input.customer_atoms,
            credit_atoms: "0",
            supplier_cell: 0,
          }
        : { ok: false, code, message: "customer budget rejected" };
    deps.transport.fetchFast = async () => {
      upstreamCalls++;
      return json({
        id: "probe",
        model: "behavior-review",
        choices: [{ message: { role: "assistant", content: "worked" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 1, completion_tokens: 1 },
      });
    };
    const request = () =>
      postBudgetRequest(
        deps,
        fx.rawKey,
        {
          model: "behavior-review",
          messages: [{ role: "user", content: "hello" }],
        },
        "chat",
      );
    expect((await request()).status).toBe(402);
    expect(upstreamCalls).toBe(0);
    funded = true;
    expect((await request()).status).toBe(200);
    expect(upstreamCalls).toBe(1);
  },
);
