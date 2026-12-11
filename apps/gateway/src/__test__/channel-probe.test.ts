import { expect, test } from "bun:test";
import { SmartRouter } from "@gateway/runtime";
import { probeChannelConnectivity } from "../channel-probe.ts";
import { addBuiltinPlugin, makeSnapshot } from "./proxy-fixture.ts";

function channelFixture(baseUrl: string, status: number) {
  const snapshot = makeSnapshot(1, [], []);
  snapshot.channels.set("channel", {
    id: "channel",
    account_id: "account",
    name: "DeepSeek Anthropic",
    adapter_version_id: addBuiltinPlugin(snapshot, "anthropic"),
    base_url: baseUrl,
    secret_ciphertext: "fixture-ciphertext",
    rpm: 60,
    concurrency: 4,
    state: "ACTIVE",
    connection_revision: 1,
    verified_connection_revision: 1,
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

test("a channel probe rejects an unavailable bound adapter without making a request", async () => {
  const { deps, requests } = channelFixture("https://proxy.example.test", 200);
  const channel = deps.snapshot.get().channels.get("channel")!;
  deps.snapshot.get().plugins.delete(channel.adapter_version_id);
  const result = await probeChannelConnectivity(deps, "channel", { timeout_ms: 1000 });
  expect(result).toMatchObject({ status: 400, body: { error: { code: "unknown_provider" } } });
  expect(requests).toHaveLength(0);
});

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

test.each([undefined, "deepseek-chat"])(
  "models mode sends an unbilled GET with model %s",
  async (upstream_model) => {
    const { deps, requests } = channelFixture("https://api.deepseek.com/anthropic", 200);
    const result = await probeChannelConnectivity(deps, "channel", {
      timeout_ms: 1000,
      mode: "models",
      upstream_model,
      operation: "messages",
    });
    expect(result.status).toBe(200);
    expect(requests.map(({ method, url }) => [method, url])).toEqual([
      ["GET", "https://api.deepseek.com/models"],
    ]);
  },
);

test("chat_minimal without an inference model cannot recover from a models response", async () => {
  const { deps, requests } = channelFixture("https://api.deepseek.com/anthropic", 200);
  const router = new SmartRouter();
  router.recordCooldown("channel", "quota_quarantine", 60_000);
  const result = await probeChannelConnectivity({ ...deps, router }, "channel", {
    timeout_ms: 1000,
    mode: "chat_minimal",
    recover_on_success: true,
  });
  expect(result.status).toBe(400);
  expect(requests).toHaveLength(0);
  expect(router.peekAvailable("channel")).toBe(false);
});

test.each([false, true])(
  "probe recovery requires the original incident (new failure %s)",
  async (newFailure) => {
    const { deps } = channelFixture("https://api.deepseek.com/anthropic", 200);
    const router = new SmartRouter();
    router.recordCooldown("channel", "quota_quarantine", 60_000);
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const originalFetch = deps.transport.fetch;
    deps.transport.fetch = async (url, init) => {
      started.resolve();
      await finish.promise;
      return originalFetch(url, init);
    };
    const result = probeChannelConnectivity({ ...deps, router }, "channel", {
      timeout_ms: 1000,
      mode: "models",
      recover_on_success: true,
    });
    await started.promise;
    if (newFailure) {
      router.recordCooldown("channel", "auth_quarantine", 60_000);
    }
    finish.resolve();
    expect((await result).body).toMatchObject({ recovered: !newFailure });
    expect(router.peekAvailable("channel")).toBe(!newFailure);
  },
);
