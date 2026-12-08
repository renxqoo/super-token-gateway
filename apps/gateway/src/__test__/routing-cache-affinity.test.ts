import { expect, test } from "bun:test";
import type { ChannelRecord, ModelRecord, PriceVersionRecord, RouteRecord } from "@gateway/ledger";
import { SmartRouter } from "@gateway/runtime";
import { selectInferenceRoutes } from "../inference/candidates.ts";
import { extractStickyAffinityContext } from "../inference/routing-extensions.ts";
import { ProxyRuntimeState } from "../proxy-state.ts";
import { makeSnapshot } from "./proxy-fixture.ts";

test("prefix-fingerprint affinity stays off unless the model sets cache_affinity_min_tokens", () => {
  const system = "You are a meticulous coding agent. ".repeat(200);
  const longBody = {
    messages: [
      { role: "system", content: system },
      { role: "user", content: "Refactor the parser." },
    ],
  };
  const chars = system.length + 20;
  expect(
    extractStickyAffinityContext(
      "acct-1",
      "agent-pro",
      "chat",
      longBody,
      new Headers(),
      chars,
      undefined,
    ),
  ).toBeUndefined();

  const enabled = extractStickyAffinityContext(
    "acct-1",
    "agent-pro",
    "chat",
    longBody,
    new Headers(),
    chars,
    1_024,
  );
  expect(enabled?.fingerprint).toBe(true);
  expect(enabled?.key.startsWith("acct-1:agent-pro:fp:")).toBe(true);
  const nextTurn = extractStickyAffinityContext(
    "acct-1",
    "agent-pro",
    "chat",
    {
      messages: [
        ...longBody.messages,
        { role: "assistant", content: "Done." },
        { role: "user", content: "Now add tests." },
      ],
    },
    new Headers(),
    chars + 40,
    1_024,
  );
  expect(nextTurn?.key).toBe(enabled?.key);

  expect(
    extractStickyAffinityContext(
      "acct-1",
      "agent-pro",
      "chat",
      longBody,
      new Headers(),
      chars,
      100_000,
    ),
  ).toBeUndefined();
});

test("symptom: providerPrefs ignore/only/zdr are bypassed during sticky resolution and multi-route channels fail sticky check", () => {
  const custPrice: PriceVersionRecord = {
    id: "cust",
    side: "CUSTOMER",
    currency: "USD",
    basis: "REQUEST_COMPLETION",
    rates: { requests: { numerator: "1", denominator: "1" } },
    ceilings: {},
    source_digest: "test",
  };
  const supPrice: PriceVersionRecord = {
    ...custPrice,
    id: "sup",
    side: "SUPPLIER",
  };
  const chA: ChannelRecord = {
    id: "ch-a",
    account_id: "acct-a",
    name: "chan-a",
    kind: "openai",
    provider_plugin_id: null,
    base_url: "https://a.example.test/v1",
    secret_ciphertext: "cipher",
    rpm: 60,
    concurrency: 10,
    enabled: true,
    routing_policy: { zdr: false },
    adapter_config: {},
    config_revision: 1,
  };
  const chB: ChannelRecord = {
    ...chA,
    id: "ch-b",
    account_id: "acct-b",
    name: "chan-b",
    base_url: "https://b.example.test/v1",
    routing_policy: { zdr: true },
  };
  const makeTestRoute = (
    id: string,
    channelId: string,
    operations: RouteRecord["operations"],
    enabled = true,
  ): RouteRecord => ({
    id,
    model_name: "m",
    channel_id: channelId,
    upstream_model: "m",
    operations,
    billing_price_id: custPrice.id,
    cost_version_id: supPrice.id,
    priority: 10,
    weight: 10,
    enabled,
    plugin_pipeline: [],
    adapter_overrides: {},
    request_policy: {},
    retry_policy: {},
  });
  const model: ModelRecord = {
    name: "m",
    operations: ["chat", "embeddings"],
    routing_strategy: "WEIGHTED",
    max_output_tokens: 1024,
    enabled: true,
  };

  const snap = makeSnapshot(1, [], []);
  snap.models.set("m", model);
  snap.channels.set("ch-a", chA);
  snap.channels.set("ch-b", chB);
  snap.accounts.set("acct-a", { id: "acct-a", name: "a", state: "ACTIVE" } as never);
  snap.accounts.set("acct-b", { id: "acct-b", name: "b", state: "ACTIVE" } as never);
  snap.prices.set(custPrice.id, custPrice);
  snap.prices.set(supPrice.id, supPrice);
  snap.routesByModel.set("m", [
    makeTestRoute("ra-embed", "ch-a", ["embeddings"], true),
    makeTestRoute("ra-chat", "ch-a", ["chat"], true),
    makeTestRoute("rb-chat", "ch-b", ["chat"], true),
  ]);

  const router = new SmartRouter();
  const state = new ProxyRuntimeState();
  state.setStickyChannel("ba:m:sess", "ch-a", 60_000);

  const baseReq = {
    deps: {
      router,
      snapshot: { pluginSignal: () => new AbortController().signal },
      config: {},
      metrics: { routing: { observeDecision: () => {} } },
    },
    state,
    snap,
    model,
    operation: "chat" as const,
    isStream: false,
    outputBound: 128,
    clientBody: {},
    billingAccount: { id: "ba", currency: "USD", customer_group_id: null },
    stickyAffinity: {
      key: "ba:m:sess",
      fingerprint: false,
      hasExplicitCacheControl: false,
      extendedCacheTtl: false,
      estimatedInputTokens: 2048,
    },
    routing: { ordering: undefined, failover: {} },
  };

  const ignored = selectInferenceRoutes({
    ...baseReq,
    providerPrefs: { ignore: ["chan-a"] },
  } as never);
  expect(ignored.stickyPrimaryChannelId).toBeUndefined();
  expect(ignored.selected.map((s) => s.route.channel_id)).toEqual(["ch-b"]);

  const zdrOnly = selectInferenceRoutes({
    ...baseReq,
    providerPrefs: { zdr: true },
  } as never);
  expect(zdrOnly.stickyPrimaryChannelId).toBeUndefined();
  expect(zdrOnly.selected.map((s) => s.route.channel_id)).toEqual(["ch-b"]);

  const multiRouteDisabledFirst = makeSnapshot(2, [], []);
  multiRouteDisabledFirst.models = snap.models;
  multiRouteDisabledFirst.channels = snap.channels;
  multiRouteDisabledFirst.accounts = snap.accounts;
  multiRouteDisabledFirst.prices = snap.prices;
  multiRouteDisabledFirst.routesByModel.set("m", [
    makeTestRoute("ra-disabled", "ch-a", ["chat"], false),
    makeTestRoute("ra-chat", "ch-a", ["chat"], true),
    makeTestRoute("rb-chat", "ch-b", ["chat"], true),
  ]);
  const stickyMulti = selectInferenceRoutes({
    ...baseReq,
    snap: multiRouteDisabledFirst,
  } as never);
  expect(stickyMulti.stickyPrimaryChannelId).toBe("ch-a");
  expect(stickyMulti.selected[0]?.route.channel_id).toBe("ch-a");

  const filterCases = [
    { name: "only", prefs: { only: ["chan-b"] } },
    { name: "accountOnly", prefs: { accountOnly: ["chan-b"] } },
    { name: "ignore", prefs: { ignore: ["chan-a"] } },
    { name: "zdr", prefs: { zdr: true } },
    { name: "dataCollection", prefs: { dataCollection: "deny" as const } },
    { name: "preferredMaxLatency", prefs: { preferredMaxLatency: 0.5 } },
    { name: "preferredMinThroughput", prefs: { preferredMinThroughput: 10 } },
  ];
  for (const { name, prefs } of filterCases) {
    const res = selectInferenceRoutes({
      ...baseReq,
      providerPrefs: prefs,
    } as never);
    if (name !== "preferredMaxLatency" && name !== "preferredMinThroughput") {
      expect(
        res.selected.some((s) => s.route.channel_id === "ch-a"),
        name,
      ).toBe(false);
    }
    expect(res.stickyPrimaryChannelId, name).toBeUndefined();
  }
});
