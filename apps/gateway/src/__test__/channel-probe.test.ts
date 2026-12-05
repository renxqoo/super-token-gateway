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

test("symptom: DeepSeek Anthropic model-list probes use the Anthropic prefix and the wrong auth", async () => {
  const { deps, requests } = channelFixture("https://api.deepseek.com/anthropic/", 200);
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
