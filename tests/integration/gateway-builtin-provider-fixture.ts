import { expect } from "bun:test";
import type { RequestPolicy } from "@gateway/contracts";
import type { Protocol } from "@gateway/kernel";
import { createGatewayRuntime, type GatewayConfig } from "@gateway/gateway";
import { createMockApp, type Scenario } from "../../apps/mock-providers/src/app.ts";
import { makeConfig, db, internalCall } from "./gateway-fixture.ts";

type FixtureRoute = {
  provider: string;
  upstreamModel: string;
  scenario: Scenario;
  priority?: number;
  attemptTimeoutMs?: number;
  requestPolicy?: RequestPolicy;
};

type BuiltinProviderFixture = {
  runtime: ReturnType<typeof createGatewayRuntime>;
  requestCount: () => number;
  requests: { path: string; body: Record<string, unknown> }[];
  key: string;
  providers: string[];
  addModel: (
    model: string,
    routes: readonly FixtureRoute[],
    operations?: Protocol[],
  ) => Promise<void>;
};

export async function withBuiltinProviderFixture(
  run: (fixture: BuiltinProviderFixture) => Promise<void>,
  config?: Partial<GatewayConfig>,
) {
  const requests: BuiltinProviderFixture["requests"] = [];
  const upstream = createMockApp("builtin-matrix");
  const listener = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      if (request.method === "POST") {
        requests.push({
          path: new URL(request.url).pathname,
          body: (await request.clone().json()) as Record<string, unknown>,
        });
      }
      return upstream.app.fetch(request);
    },
  });
  const runtime = createGatewayRuntime({ config: makeConfig(config), db });
  const paths: Record<string, string> = {
    openai: "/openai",
    openai_compatible: "/openai-compatible",
    anthropic: "/anthropic",
    gemini: "/gemini",
    azure: "/azure",
    bedrock: "/bedrock",
    vertex: "/vertex/v1/projects/test/locations/test/publishers/google",
    deepseek: "/deepseek",
    ollama: "/ollama",
    qwen: "/qwen",
    volcengine: "/volcengine",
    zhipu: "/zhipu",
    moonshot: "/moonshot",
    minimax: "/minimax",
    openrouter: "/openrouter",
  };
  const credentials: Record<string, string> = {
    vertex: JSON.stringify({
      access_token: "fixture-vertex",
      expires_at: new Date(Date.now() + 60_000).toISOString(),
    }),
    bedrock: JSON.stringify({
      accessKeyId: "AKIAFIXTURE00000000",
      secretAccessKey: "fixtureSecretKeyForSignatureTesting",
      region: "us-east-1",
    }),
  };

  try {
    await runtime.start();
    const fixtureName = `builtin-matrix-${crypto.randomUUID()}`;
    const put = async (path: string, body: unknown) => {
      const result = await internalCall(runtime.internalApp, "PUT", path, body);
      expect(result.status, JSON.stringify(result.data.error)).toBe(200);
      return result.data;
    };
    const billingAccount = await put("/internal/v1/billing-accounts", {
      name: fixtureName,
      currency: "USD",
    });
    const key = await put("/internal/v1/api-keys", {
      billing_account_id: billingAccount.id,
      name: "fixture",
    });
    const account = await put("/internal/v1/upstream-accounts", { name: fixtureName });
    await runtime.ledger.creditWallet({
      billing_account_id: String(billingAccount.id),
      kind: "CASH",
      currency: "USD",
      external_ref: `${fixtureName}-credit`,
      amount_atoms: "10000000",
    });
    await runtime.ledger.rechargeSupplier({
      account_id: String(account.id),
      currency: "USD",
      external_ref: `${fixtureName}-recharge`,
      amount_atoms: "10000000",
    });
    const prices = await Promise.all(
      ["CUSTOMER", "SUPPLIER"].map((side) =>
        runtime.catalog.createPriceVersion({
          side: side as "CUSTOMER" | "SUPPLIER",
          currency: "USD",
          rates: {
            input_tokens: { numerator: "2", denominator: "1" },
            cached_input_tokens: { numerator: "1", denominator: "1" },
            output_tokens: { numerator: "3", denominator: "1" },
          },
          ceilings: { input_tokens: "1000", cached_input_tokens: "1000", output_tokens: "128" },
        }),
      ),
    );
    await runtime.snapshot.load();

    async function addModel(
      model: string,
      routes: readonly FixtureRoute[],
      operations: Protocol[] = ["chat"],
    ) {
      await put("/internal/v1/models", {
        name: model,
        operations,
        max_output_tokens: 128,
      });
      for (const [index, route] of routes.entries()) {
        const path = paths[route.provider];
        if (path === undefined) throw new Error(`Missing mock provider path for ${route.provider}`);
        upstream.scenarios.set(route.upstreamModel, route.scenario);
        const channel = await put("/internal/v1/channels", {
          account_id: account.id,
          name: `${model}-${index}`,
          kind: route.provider,
          base_url: `http://127.0.0.1:${listener.port}${path}`,
          api_key: credentials[route.provider] ?? "fixture-upstream-key",
        });
        await put("/internal/v1/routes", {
          model_name: model,
          upstream_model: route.upstreamModel,
          channel_id: channel.id,
          operations,
          priority: route.priority ?? 10,
          ...(route.requestPolicy ? { request_policy: route.requestPolicy } : {}),
          ...(route.attemptTimeoutMs !== undefined
            ? { retry_policy: { attempt_timeout_ms: route.attemptTimeoutMs } }
            : {}),
          billing_price_id: prices[0]!.id,
          cost_version_id: prices[1]!.id,
        });
      }
    }
    await run({
      runtime,
      requests,
      providers: Object.keys(paths),
      key: String(key.key),
      addModel,
      requestCount: () => upstream.stats.requests,
    });
  } finally {
    try {
      await runtime.close();
    } finally {
      await listener.stop(true);
    }
  }
}
