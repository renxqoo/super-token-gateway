import { expect, test } from "bun:test";
import { providerBalanceQuerySchema } from "@gateway/contracts";
import { fetchProviderBalance } from "../provider-balance.ts";
import { addBuiltinPlugin, makeSnapshot } from "./proxy-fixture.ts";

const accountId = "10000000-0000-4000-a000-000000000001";
const channelId = "10000000-0000-4000-a000-000000000002";

const creditsQuery = {
  path: "/api/v1/chat/credit",
  amount_path: "data",
  unit: "credits",
  success: { path: "code", equals: 200 },
};

function fixture(
  baseUrl: string,
  body: string,
  balanceQuery: unknown = creditsQuery,
  adapter = "openai",
) {
  const snapshot = makeSnapshot(1, [], []);
  snapshot.channels.set(channelId, {
    id: channelId,
    account_id: accountId,
    name: "Upstream",
    adapter_version_id: addBuiltinPlugin(snapshot, adapter),
    base_url: baseUrl,
    secret_ciphertext: "fixture-ciphertext",
    rpm: 6,
    concurrency: 1,
    state: "DRAFT",
    connection_revision: 1,
    verified_connection_revision: null,
    routing_policy: {},
    adapter_config: {},
    config_revision: 1,
  });
  const requests: Request[] = [];
  const deps = {
    readBalanceConnection: async () => {
      const result = providerBalanceQuerySchema.safeParse(balanceQuery);
      return result.success
        ? { id: "fixture-balance", balance: result.data, revision: 1 }
        : undefined;
    },
    snapshot: {
      isLoaded: () => true,
      get: () => snapshot,
      load: async () => snapshot,
      decryptChannelSecret: () => "fixture-channel-key",
    },
    transport: {
      async fetch(url: URL, init: RequestInit) {
        requests.push(new Request(url, init));
        return new Response(body);
      },
    },
  };
  return { deps, requests };
}

test("an unavailable bound adapter prevents sending the channel credential", async () => {
  const { deps, requests } = fixture("https://relay.example.test", '{"code":200,"data":79}');
  deps.snapshot
    .get()
    .plugins.delete(deps.snapshot.get().channels.get(channelId)!.adapter_version_id);
  await expect(
    fetchProviderBalance(deps, accountId, channelId, new AbortController().signal),
  ).rejects.toMatchObject({ status: 422, code: "unsupported_balance_credential" });
  expect(requests).toHaveLength(0);
});

test.each([
  ["79", "79"],
  ["0", "0"],
  ["0.0000001", "0.0000001"],
  ["9007199254740993.25", "9007199254740993.25"],
] as const)(
  "Kie Credits preserves the exact value %s from a bound draft channel",
  async (raw, amount) => {
    const { deps, requests } = fixture(
      "https://api.kie.ai/anthropic",
      `{"code":200,"data":${raw}}`,
    );
    const result = await fetchProviderBalance(
      deps,
      accountId.toUpperCase(),
      channelId.toUpperCase(),
      new AbortController().signal,
    );
    expect(result).toMatchObject({ channel_id: channelId, amount, unit: "credits" });
    expect(Number.isNaN(Date.parse(result.observed_at))).toBe(false);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      method: "GET",
      redirect: "manual",
      url: "https://api.kie.ai/api/v1/chat/credit",
    });
    expect(requests[0]!.headers.get("authorization")).toBe("Bearer fixture-channel-key");
  },
);

test("a channel belonging to another account cannot be used to observe Credits", async () => {
  const { deps, requests } = fixture("https://api.kie.ai", '{"code":200,"data":79}');
  await expect(
    fetchProviderBalance(
      deps,
      "10000000-0000-4000-a000-000000000003",
      channelId,
      new AbortController().signal,
    ),
  ).rejects.toMatchObject({ status: 404 });
  expect(requests).toHaveLength(0);
});

test("a second supplier only needs a configured path, field, unit, and authentication", async () => {
  const { deps, requests } = fixture(
    "https://relay.example.test/v1",
    '{"ok":true,"quota":{"remaining":"-73.25"}}',
    {
      path: "/account/quota",
      amount_path: "quota.remaining",
      unit: "requests",
      success: { path: "ok", equals: true },
      auth: { scheme: "header", header_name: "x-api-key" },
    },
  );
  const result = await fetchProviderBalance(
    deps,
    accountId,
    channelId,
    new AbortController().signal,
  );
  expect(result).toMatchObject({ amount: "-73.25", unit: "requests" });
  expect(requests).toHaveLength(1);
  expect(requests[0]!.url).toBe("https://relay.example.test/account/quota");
  expect(requests[0]!.headers.get("authorization")).toBeNull();
  expect(requests[0]!.headers.get("x-api-key")).toBe("fixture-channel-key");
});

test.each([null, { ...creditsQuery, path: "https://elsewhere.example.test/quota" }])(
  "a missing or invalid balance configuration %p makes no upstream request",
  async (query) => {
    const { deps, requests } = fixture("https://relay.example.test", "{}", query);
    await expect(
      fetchProviderBalance(deps, accountId, channelId, new AbortController().signal),
    ).rejects.toMatchObject({ status: 422, code: "balance_query_unconfigured" });
    expect(requests).toHaveLength(0);
  },
);

test("a channel using local signing credentials cannot reuse them as a balance query token", async () => {
  const { deps, requests } = fixture(
    "https://vertex.example.test",
    '{"code":200,"data":79}',
    creditsQuery,
    "vertex",
  );
  await expect(
    fetchProviderBalance(deps, accountId, channelId, new AbortController().signal),
  ).rejects.toMatchObject({ status: 422, code: "unsupported_balance_credential" });
  expect(requests).toHaveLength(0);
});

test("balance queries refuse a private channel origin", async () => {
  const { deps, requests } = fixture("https://127.0.0.1", '{"code":200,"data":79}');
  await expect(
    fetchProviderBalance(deps, accountId, channelId, new AbortController().signal),
  ).rejects.toMatchObject({ status: 422, code: "unsupported_balance_source" });
  expect(requests).toHaveLength(0);
});

test.each([
  '{"code":401,"data":0}',
  '{"code":200,"data":null}',
  '{"code":200,"data":{"exact":"1"}}',
])("an invalid Kie success envelope %s never appears as a zero balance", async (body) => {
  const { deps } = fixture("https://api.kie.ai", body);
  await expect(
    fetchProviderBalance(deps, accountId, channelId, new AbortController().signal),
  ).rejects.toMatchObject({ status: 502, code: "invalid_upstream_balance" });
});
