import { expect, test } from "bun:test";
import type { RouteRecord } from "@gateway/ledger";
import { SmartRouter } from "@gateway/runtime";
import { probeChannelConnectivity } from "../channel-probe.ts";
import { makeSnapshot } from "./proxy-fixture.ts";

function channelFixture(baseUrl: string, status: number) {
  const snapshot = makeSnapshot(1, [], []);
  snapshot.channels.set("channel", {
    id: "channel",
    account_id: "account",
    name: "DeepSeek Anthropic",
    kind: "anthropic",
    provider_plugin_id: null,
    base_url: baseUrl,
    secret_ciphertext: "fixture-ciphertext",
    rpm: 60,
    concurrency: 4,
    enabled: true,
    routing_policy: {},
    adapter_config: {},
    config_revision: 1,
  });
  const requests: Request[] = [];
  const deps = {
    config: { allowPrivateUpstreams: false, privateUpstreamCidrs: [] },
    snapshot: {
      isLoaded: () => true,
      get: () => snapshot,
      load: async () => snapshot,
      decryptChannelSecret: () => "fixture-key",
    },
    transport: {
      async fetch(url: URL, init: RequestInit) {
        requests.push(new Request(url, init));
        return Response.json({ object: "list", data: [{ id: "deepseek-flash" }] }, { status });
      },
    },
  };
  return { deps, requests };
}

test.each(["https://api.deepseek.com/anthropic", "https://api.deepseek.com/anthropic/"])(
  "symptom: %s model-list probe uses the Anthropic prefix and the wrong auth",
  async (base) => {
    const { deps, requests } = channelFixture(base, 200);
    const result = await probeChannelConnectivity(deps, "channel", { timeout_ms: 1000 });

    expect(
      requests.map((request) => ({
        method: request.method,
        url: request.url,
        authorization: request.headers.get("authorization"),
        apiKey: request.headers.get("x-api-key"),
      })),
    ).toEqual([
      {
        method: "GET",
        url: "https://api.deepseek.com/models",
        authorization: "Bearer fixture-key",
        apiKey: null,
      },
    ]);
    expect(result.body).toMatchObject({ ok: true, reachable: true, http_status: 200 });
  },
);

test.each([
  ["https://proxy.example.test/anthropic", "https://proxy.example.test/anthropic/v1/models"],
  ["https://api.deepseek.com/custom", "https://api.deepseek.com/custom/v1/models"],
] as const)(
  "an ordinary compatible channel keeps its configured model-list target at %s",
  async (base, url) => {
    const { deps, requests } = channelFixture(base, 200);
    await probeChannelConnectivity(deps, "channel", { timeout_ms: 1000 });

    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toBe(url);
    expect(requests[0]!.headers.get("x-api-key")).toBe("fixture-key");
    expect(requests[0]!.headers.get("authorization")).toBeNull();
  },
);

test("a model-specific probe keeps the official Anthropic inference endpoint and auth", async () => {
  const { deps, requests } = channelFixture("https://api.deepseek.com/anthropic", 404);
  const result = await probeChannelConnectivity(deps, "channel", {
    timeout_ms: 1000,
    operation: "messages",
    upstream_model: "deepseek-chat",
  });

  expect(requests).toHaveLength(1);
  expect(requests[0]!.url).toBe("https://api.deepseek.com/anthropic/v1/messages");
  expect(requests[0]!.method).toBe("POST");
  expect(requests[0]!.headers.get("x-api-key")).toBe("fixture-key");
  expect(requests[0]!.headers.get("authorization")).toBeNull();
  expect(await requests[0]!.json()).toMatchObject({ model: "deepseek-chat" });
  expect(result.body).toMatchObject({ ok: false, http_status: 404, probe_method: "POST" });
});

test.each([404, 405])(
  "symptom: model-list HTTP %i is reported as a successful probe",
  async (status) => {
    const { deps, requests } = channelFixture("https://proxy.example.test/anthropic", status);
    const result = await probeChannelConnectivity(deps, "channel", { timeout_ms: 1000 });

    expect(requests.map((request) => request.url)).toEqual([
      "https://proxy.example.test/anthropic/v1/models",
    ]);
    expect(result.body).toMatchObject({ ok: false, reachable: true, http_status: status });
  },
);

test.each([
  {
    name: "openai error envelope",
    payload: { error: { message: "overloaded", type: "server_error" } },
  },
  {
    name: "anthropic error envelope",
    payload: { type: "error", error: { type: "overloaded_error", message: "Overloaded" } },
  },
])(
  "symptom: HTTP 200 logical JSON error ($name) falsely recovers an OPEN circuit on probe",
  async ({ payload }) => {
    const snapshot = makeSnapshot(1, [], []);
    snapshot.channels.set("channel", {
      id: "channel",
      account_id: "account",
      name: "Relay OpenAI",
      kind: "openai",
      provider_plugin_id: null,
      base_url: "https://relay.example.test/v1",
      secret_ciphertext: "fixture-ciphertext",
      rpm: 60,
      concurrency: 4,
      enabled: true,
      routing_policy: { health_probe: { enabled: true, mode: "chat_minimal" } },
      adapter_config: {},
      config_revision: 1,
    });
    const router = new SmartRouter({ failureThreshold: 1, baseOpenMs: 60_000 });
    router.recordFailure("channel", "retryable");
    expect(router.snapshotChannelById("channel")?.state).toBe("OPEN");

    const result = await probeChannelConnectivity(
      {
        config: { allowPrivateUpstreams: false, privateUpstreamCidrs: [] },
        router,
        snapshot: {
          isLoaded: () => true,
          get: () => snapshot,
          load: async () => snapshot,
          decryptChannelSecret: () => "fixture-key",
        },
        transport: {
          async fetch() {
            return Response.json(payload, { status: 200 });
          },
        },
      },
      "channel",
      {
        timeout_ms: 1000,
        mode: "chat_minimal",
        upstream_model: "gpt-4o",
        recover_on_success: true,
      },
    );

    expect(result.body).toMatchObject({ ok: false, recovered: false, http_status: 200 });
    expect(router.snapshotChannelById("channel")?.state).toBe("OPEN");
  },
);

test("symptom: chat_minimal auto-model selection picks an embeddings route ahead of a chat route", async () => {
  const makeTestRoute = (
    id: string,
    modelName: string,
    upstreamModel: string,
    operations: RouteRecord["operations"],
  ): RouteRecord => ({
    id,
    model_name: modelName,
    channel_id: "channel",
    upstream_model: upstreamModel,
    operations,
    billing_price_id: "p1",
    cost_version_id: "p2",
    priority: 10,
    weight: 10,
    enabled: true,
    plugin_pipeline: [],
    adapter_overrides: {},
    request_policy: {},
    retry_policy: {},
  });
  const snapshot = makeSnapshot(1, [], []);
  snapshot.routesByModel.set("embed-model", [
    makeTestRoute("r-embed", "embed-model", "text-embedding-3-large", ["embeddings"]),
  ]);
  snapshot.routesByModel.set("chat-model", [
    makeTestRoute("r-chat", "chat-model", "gpt-4o-mini", ["chat"]),
  ]);
  snapshot.channels.set("channel", {
    id: "channel",
    account_id: "account",
    name: "Multi-op OpenAI",
    kind: "openai",
    provider_plugin_id: null,
    base_url: "https://api.example.test/v1",
    secret_ciphertext: "fixture-ciphertext",
    rpm: 60,
    concurrency: 4,
    enabled: true,
    routing_policy: {},
    adapter_config: {},
    config_revision: 1,
  });
  const bodies: unknown[] = [];
  await probeChannelConnectivity(
    {
      config: { allowPrivateUpstreams: false, privateUpstreamCidrs: [] },
      snapshot: {
        isLoaded: () => true,
        get: () => snapshot,
        load: async () => snapshot,
        decryptChannelSecret: () => "fixture-key",
      },
      transport: {
        async fetch(_url: URL, init: RequestInit) {
          bodies.push(init.body ? JSON.parse(String(init.body)) : null);
          return Response.json({ id: "ok", choices: [{ message: { content: "." } }] });
        },
      },
    },
    "channel",
    { timeout_ms: 1000, mode: "chat_minimal" },
  );
  expect(bodies).toEqual([expect.objectContaining({ model: "gpt-4o-mini" })]);
});

function* permutations<T>(items: T[]): Generator<T[]> {
  if (items.length <= 1) {
    yield items;
    return;
  }
  for (let i = 0; i < items.length; i++) {
    for (const rest of permutations([...items.slice(0, i), ...items.slice(i + 1)])) {
      yield [items[i]!, ...rest];
    }
  }
}

test("property: chat_minimal auto-model selection picks the chat route across all 24 operation orderings", async () => {
  const specs: Array<[string, string, RouteRecord["operations"]]> = [
    ["embed-m", "text-embedding-3-large", ["embeddings"]],
    ["img-m", "gpt-image-1", ["images"]],
    ["vid-m", "sora-2", ["videos"]],
    ["chat-m", "gpt-4o-mini", ["chat"]],
  ];
  for (const order of permutations(specs)) {
    const snapshot = makeSnapshot(1, [], []);
    for (const [modelName, upstreamModel, operations] of order) {
      snapshot.routesByModel.set(modelName, [
        {
          id: `r-${modelName}`,
          model_name: modelName,
          channel_id: "channel",
          upstream_model: upstreamModel,
          operations,
          billing_price_id: "p1",
          cost_version_id: "p2",
          priority: 10,
          weight: 10,
          enabled: true,
          plugin_pipeline: [],
          adapter_overrides: {},
          request_policy: {},
          retry_policy: {},
        },
      ]);
    }
    snapshot.channels.set("channel", {
      id: "channel",
      account_id: "account",
      name: "Multi-op OpenAI",
      kind: "openai",
      provider_plugin_id: null,
      base_url: "https://api.example.test/v1",
      secret_ciphertext: "fixture-ciphertext",
      rpm: 60,
      concurrency: 4,
      enabled: true,
      routing_policy: {},
      adapter_config: {},
      config_revision: 1,
    });
    let chosenModel: unknown;
    await probeChannelConnectivity(
      {
        config: { allowPrivateUpstreams: false, privateUpstreamCidrs: [] },
        snapshot: {
          isLoaded: () => true,
          get: () => snapshot,
          load: async () => snapshot,
          decryptChannelSecret: () => "fixture-key",
        },
        transport: {
          async fetch(_url: URL, init: RequestInit) {
            chosenModel = (JSON.parse(String(init.body)) as { model?: unknown }).model;
            return Response.json({ id: "ok", choices: [{ message: { content: "." } }] });
          },
        },
      },
      "channel",
      { timeout_ms: 1000, mode: "chat_minimal" },
    );
    expect(chosenModel, order.map(([m]) => m).join(",")).toBe("gpt-4o-mini");
  }
});
