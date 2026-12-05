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
        return new Response("probe", { status });
      },
    },
  };
  return { deps, requests };
}

test("official", async () => {
  for (const [base, path, auth] of [
    ["https://api.deepseek.com/anthropic/", "/models", "bearer"],
    ["https://api.deepseek.com/anthropic", "/models", "bearer"],
    ["https://proxy.example.test/anthropic", "/anthropic/v1/models", "header"],
    ["https://api.deepseek.com/custom", "/custom/v1/models", "header"],
  ] as const) {
    const { deps, requests } = channelFixture(base, 200);
    const result = await probeChannelConnectivity(deps, "channel", { timeout_ms: 1000 });
    expect(result.body).toMatchObject({ ok: true, reachable: true, http_status: 200 });
    expect(requests).toHaveLength(1);
    expect(requests[0]!.method).toBe("GET");
    expect(requests[0]!.url).toBe(new URL(path, base).href);
    expect(requests[0]!.headers.get("authorization")).toBe(
      auth === "bearer" ? "Bearer fixture-key" : null,
    );
    expect(requests[0]!.headers.get("x-api-key")).toBe(auth === "header" ? "fixture-key" : null);
  }
});

test("status", async () => {
  for (const [status, ok, reachable] of [
    [200, true, true],
    [404, false, true],
    [405, false, true],
    [401, false, false],
    [403, false, false],
    [503, false, false],
  ] as const) {
    const { deps } = channelFixture("https://proxy.example.test/anthropic", status);
    const result = await probeChannelConnectivity(deps, "channel", { timeout_ms: 1000 });
    expect(result.body).toMatchObject({ ok, reachable, http_status: status, probe_method: "GET" });
  }
});

test("inference", async () => {
  for (const status of [200, 404]) {
    const { deps, requests } = channelFixture("https://api.deepseek.com/anthropic", status);
    const result = await probeChannelConnectivity(deps, "channel", {
      operation: "messages",
      upstream_model: "deepseek-chat",
      timeout_ms: 1000,
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]!.method).toBe("POST");
    expect(requests[0]!.url).toBe("https://api.deepseek.com/anthropic/v1/messages");
    expect(requests[0]!.headers.get("x-api-key")).toBe("fixture-key");
    expect(requests[0]!.headers.get("authorization")).toBeNull();
    expect(await requests[0]!.json()).toMatchObject({ model: "deepseek-chat" });
    expect(result.body).toMatchObject({
      ok: status === 200,
      http_status: status,
      probe_method: "POST",
    });
  }
});
