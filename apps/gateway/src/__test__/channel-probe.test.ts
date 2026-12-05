import { expect, test } from "bun:test";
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
