import { describe, expect, test } from "bun:test";
import type { ChannelRecord, ModelRecord, PriceVersionRecord, RouteRecord } from "@gateway/ledger";
import { getBuiltinProvider, PluginPipelineEngine } from "@gateway/plugin-engine";
import { createKey, SmartRouter } from "@gateway/runtime";
import { handleInferenceRequest } from "../proxy.ts";
import {
  makeApiKey,
  makeBillingAccount,
  makeConfig,
  makeFakeDeps,
  makeSnapshot,
} from "./proxy-fixture.ts";

function makeJsonPrice(
  id: string,
  side: "CUSTOMER" | "SUPPLIER",
  rate: string,
): PriceVersionRecord {
  return {
    id,
    side,
    currency: "USD",
    basis: "PROVIDER_USAGE",
    rates: {
      input_tokens: { numerator: rate, denominator: "1" },
      output_tokens: { numerator: rate, denominator: "1" },
    },
    ceilings: { input_tokens: "100000", output_tokens: "10000" },
    source_digest: `d-${id}`,
  };
}

function makeGatewayHarness(options: {
  upstreamHandler: (
    url: URL,
    body: Record<string, unknown>,
    req: Request,
  ) => Response | Promise<Response>;
  channels: Array<{
    id: string;
    name: string;
    rpm?: number;
    concurrency?: number;
    routing_policy?: Record<string, unknown>;
  }>;
  models: ModelRecord[];
  routes: Array<{
    id: string;
    model_name: string;
    channel_id: string;
    upstream_model: string;
    priority?: number;
    weight?: number;
    customerRate?: string;
    overrides?: RouteRecord["adapter_overrides"];
  }>;
  router?: SmartRouter;
  keyModels?: string[];
  accountRoutingPrefs?: Record<string, unknown>;
  blockModeration?: boolean;
}) {
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      const parsed = (await req.json()) as Record<string, unknown>;
      return options.upstreamHandler(url, parsed, req);
    },
  });
  const baseUrl = `http://127.0.0.1:${server.port}`;
  const rawKey = createKey();
  const account = {
    ...makeBillingAccount("acct-1", 100),
    ...(options.accountRoutingPrefs
      ? { routing_preferences: options.accountRoutingPrefs as never }
      : {}),
  };
  const apiKey = { ...makeApiKey(rawKey, account.id), models: options.keyModels ?? [] };
  const snap = makeSnapshot(1, [account], [apiKey]);
  snap.accounts.set("up-acct", {
    id: "up-acct",
    name: "upstream-account",
    state: "ACTIVE",
    revision: "rev-1",
  });
  const custPrice = makeJsonPrice("p-cust", "CUSTOMER", "1000000000");
  const supPrice = makeJsonPrice("p-sup", "SUPPLIER", "500000000");
  snap.prices.set(custPrice.id, custPrice);
  snap.prices.set(supPrice.id, supPrice);
  const builtinOpenAi = getBuiltinProvider("openai")!;
  snap.plugins.set("plugin-openai", {
    id: "plugin-openai",
    name: builtinOpenAi.name,
    version: builtinOpenAi.version,
    capability: "PROVIDER",
    kind: "DECLARATIVE",
    digest: builtinOpenAi.digest,
    wasm_bytes: null,
    webhook_config: null,
    provider_config: builtinOpenAi.provider_config,
    signature: null,
    signing_key_id: null,
    manifest: {},
    enabled: true,
    builtin: true,
  });

  for (const ch of options.channels) {
    const channel: ChannelRecord = {
      id: ch.id,
      account_id: "up-acct",
      name: ch.name,
      adapter_version_id: "plugin-openai",
      base_url: `${baseUrl}/${ch.id}`,
      secret_ciphertext: "enc",
      rpm: ch.rpm ?? 1000,
      concurrency: ch.concurrency ?? 100,
      state: "ACTIVE",
      connection_revision: 1,
      verified_connection_revision: 1,
      routing_policy: ch.routing_policy ?? {},
      adapter_config: {},
      config_revision: 1,
    };
    snap.channels.set(channel.id, channel);
  }
  for (const model of options.models) {
    snap.models.set(model.name, model);
  }
  for (const r of options.routes) {
    const billingPrice = r.customerRate
      ? makeJsonPrice(`p-cust-${r.id}`, "CUSTOMER", r.customerRate)
      : custPrice;
    snap.prices.set(billingPrice.id, billingPrice);
    const route: RouteRecord = {
      id: r.id,
      model_name: r.model_name,
      channel_id: r.channel_id,
      upstream_model: r.upstream_model,
      operation_allowlist: null,
      operations: ["chat"],
      priority: r.priority ?? 10,
      weight: r.weight ?? 10,
      billing_price_id: billingPrice.id,
      cost_version_id: supPrice.id,
      request_policy: {},
      adapter_overrides: r.overrides ?? {},
      plugin_pipeline: options.blockModeration
        ? [{ plugin_id: "mod-1", priority: 1, enabled: true }]
        : [],
      retry_policy: {},
      enabled: true,
    };
    const existing = snap.routesByModel.get(r.model_name) ?? [];
    existing.push(route);
    snap.routesByModel.set(r.model_name, existing);
  }

  const deps = makeFakeDeps(snap, makeConfig());
  if (options.router) deps.router = options.router;
  const ledgerEvents: string[] = [];
  let openHolds = 0;
  deps.ledger = {
    acquireHold: async (input: { request_id: string; customer_atoms: string }) => {
      openHolds++;
      ledgerEvents.push("acquire");
      return {
        ok: true,
        replayed: false,
        request_id: input.request_id,
        held_atoms: input.customer_atoms,
      };
    },
    switchSupplierAttempt: async (input: { required_customer_atoms?: string }) => {
      ledgerEvents.push("switch");
      return { ok: true, held_atoms: input.required_customer_atoms ?? "1000" };
    },
    commitTerminal: async () => {
      openHolds--;
      ledgerEvents.push("commit");
      return {
        ok: true,
        charge_id: "charge-1",
        supplier_cost_atoms: "50",
      };
    },
    releaseHold: async () => {
      openHolds--;
      ledgerEvents.push("release");
      return { ok: true };
    },
    markUnknown: async () => {
      ledgerEvents.push("unknown");
      return { ok: true };
    },
    rememberProviderRequestId: async () => undefined,
  } as unknown as typeof deps.ledger;

  if (options.blockModeration) {
    deps.pluginEngine = {
      hasActiveHook: (hook: string) => hook === "on_request",
      runUnary: async () => ({
        blocked: true,
        text: "",
        code: "content_blocked",
        message: "Blocked by gateway moderation",
        audit: [],
      }),
      createStreamSession: () => null,
    } as unknown as PluginPipelineEngine;
  }

  async function callChat(body: Record<string, unknown>) {
    const rawReq = new Request("http://gw.local/v1/chat/completions", {
      method: "POST",
      headers: {
        authorization: `Bearer ${rawKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
    const ctx = {
      req: {
        raw: rawReq,
        query: () => undefined,
      },
      json: (data: unknown, status = 200, headers: Record<string, string> = {}) =>
        new Response(JSON.stringify(data), {
          status,
          headers: { "content-type": "application/json", ...headers },
        }),
    };
    return handleInferenceRequest(ctx, deps, "chat");
  }

  return {
    deps,
    callChat,
    ledgerEvents,
    get openHolds() {
      return openHolds;
    },
    close: async () => {
      server.stop(true);
      deps.state.close();
      await deps.cluster.close();
    },
  };
}

describe("Proactive capacity shedding, and semantic fallbacks", () => {
  test.each([true, false])(
    "protected context fallback requires matching execution evidence without penalizing the primary (proof=%s)",
    async (proof) => {
      const calls: Array<{ channel: string; model: string }> = [];
      const harness = makeGatewayHarness({
        channels: [
          { id: "ch-a", name: "primary-a" },
          { id: "ch-long", name: "long-ctx-b" },
        ],
        models: [
          {
            name: "chat-short",
            operations: ["chat"],
            routing_strategy: "WEIGHTED",
            adaptive_routing: {
              operations: ["chat"],
              mode: "active",
              execution_policy: "protected",
              first_content_target_ms: 2000,
              context_window_fallbacks: ["chat-long"],
            },
            max_output_tokens: 1024,
            enabled: true,
          },
          {
            name: "chat-long",
            operations: ["chat"],
            routing_strategy: "WEIGHTED",
            max_output_tokens: 1024,
            enabled: true,
          },
        ],
        routes: [
          {
            id: "r-short",
            model_name: "chat-short",
            channel_id: "ch-a",
            upstream_model: "m-short",
            overrides: {
              error_rules: proof
                ? [
                    {
                      path: "error.code",
                      equals: "context_length_exceeded",
                      when_http_status: [400],
                      retry_kind: "client_error",
                      execution: "NOT_EXECUTED",
                    },
                  ]
                : [],
            },
          },
          {
            id: "r-long",
            model_name: "chat-long",
            channel_id: "ch-long",
            upstream_model: "m-long",
          },
        ],
        upstreamHandler(url, body) {
          const ch = url.pathname.split("/")[1]!;
          calls.push({ channel: ch, model: String(body.model) });
          if (body.model === "m-short") {
            return new Response(
              JSON.stringify({
                error: {
                  code: "context_length_exceeded",
                  message: "This model's maximum context length is 128000 tokens.",
                },
              }),
              { status: 400, headers: { "content-type": "application/json" } },
            );
          }
          return new Response(
            JSON.stringify({
              id: "chatcmpl-long",
              object: "chat.completion",
              model: "m-long",
              choices: [
                {
                  index: 0,
                  message: { role: "assistant", content: "handled-long" },
                  finish_reason: "stop",
                },
              ],
              usage: { prompt_tokens: 10, completion_tokens: 4 },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        },
      });
      try {
        const resp = await harness.callChat({
          model: "chat-short",
          messages: [{ role: "user", content: "very long prompt" }],
        });
        if (!proof) {
          expect(resp.status, await resp.text()).toBe(400);
          expect(calls).toEqual([{ channel: "ch-a", model: "m-short" }]);
          expect(harness.ledgerEvents).toEqual(["acquire", "unknown"]);
          expect(harness.openHolds).toBe(1);
          expect(harness.deps.router.snapshotChannelById("ch-a")?.consecutive_failures ?? 0).toBe(
            0,
          );
          return;
        }
        expect(resp.status, await resp.clone().text()).toBe(200);
        expect(resp.headers.get("x-gateway-routed-model")).toBe("chat-long");
        expect(resp.headers.get("x-gateway-fallback-reason")).toBe("context_window_exceeded");
        expect(resp.headers.get("x-gateway-failover")).toBe("true");
        expect(calls).toEqual([
          { channel: "ch-a", model: "m-short" },
          { channel: "ch-long", model: "m-long" },
        ]);
        expect(harness.deps.router.snapshotChannelById("ch-a")?.consecutive_failures ?? 0).toBe(0);
        expect(harness.ledgerEvents).toEqual(["acquire", "switch", "commit"]);
        expect(harness.openHolds).toBe(0);
      } finally {
        await harness.close();
      }
    },
  );

  test.each([400, 403, 422])("property: policy fallback on HTTP %i", async (status) => {
    const upstreamCalls: string[] = [];
    let invalidKey = false;
    const harness = makeGatewayHarness({
      channels: [
        { id: "ch-1", name: "strict-provider" },
        { id: "ch-2", name: "alt-provider" },
      ],
      models: [
        {
          name: "chat-main",
          operations: ["chat"],
          routing_strategy: "WEIGHTED",
          max_output_tokens: 1024,
          enabled: true,
        },
        {
          name: "chat-alt",
          operations: ["chat"],
          routing_strategy: "WEIGHTED",
          max_output_tokens: 1024,
          enabled: true,
        },
        {
          name: "chat-forbidden",
          operations: ["chat"],
          routing_strategy: "WEIGHTED",
          max_output_tokens: 1024,
          enabled: true,
        },
      ],
      routes: [
        { id: "r-1", model_name: "chat-main", channel_id: "ch-1", upstream_model: "m-main" },
        { id: "r-2", model_name: "chat-alt", channel_id: "ch-2", upstream_model: "m-alt" },
        { id: "r-3", model_name: "chat-forbidden", channel_id: "ch-2", upstream_model: "m-forb" },
      ],
      keyModels: ["chat-main", "chat-alt"],
      upstreamHandler(_url, body) {
        upstreamCalls.push(String(body.model));
        if (body.model === "m-main") {
          return new Response(
            JSON.stringify({
              error: {
                code: invalidKey ? "invalid_api_key" : "content_policy_violation",
                message: "Rejected by upstream safety policy",
              },
            }),
            { status, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            id: "chatcmpl-alt",
            object: "chat.completion",
            model: "m-alt",
            choices: [
              {
                index: 0,
                message: { role: "assistant", content: "ok-alt" },
                finish_reason: "stop",
              },
            ],
            usage: { prompt_tokens: 5, completion_tokens: 3 },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });
    try {
      const okResp = await harness.callChat({
        model: "chat-main",
        content_policy_fallbacks: ["chat-forbidden", "chat-alt"],
        messages: [{ role: "user", content: "creative fiction" }],
      });
      expect(okResp.status, await okResp.clone().text()).toBe(200);
      expect(okResp.headers.get("x-gateway-routed-model")).toBe("chat-alt");
      expect(okResp.headers.get("x-gateway-fallback-reason")).toBe("content_policy_violation");
      expect(upstreamCalls).toEqual(["m-main", "m-alt"]);
      expect(harness.openHolds).toBe(0);

      upstreamCalls.length = 0;
      const forbiddenOnly = await harness.callChat({
        model: "chat-main",
        content_policy_fallbacks: ["chat-forbidden"],
        messages: [{ role: "user", content: "creative fiction" }],
      });
      expect(forbiddenOnly.status).toBe(400);
      expect(upstreamCalls).toEqual(["m-main"]);
      expect(harness.openHolds).toBe(0);
      if (status === 403) {
        upstreamCalls.length = 0;
        invalidKey = true;
        const authFailure = await harness.callChat({
          model: "chat-main",
          content_policy_fallbacks: ["chat-alt"],
          messages: [{ role: "user", content: "creative fiction" }],
        });
        expect(authFailure.status).toBe(502);
        expect(await authFailure.json()).toMatchObject({ error: { code: "upstream_auth_error" } });
        expect(upstreamCalls).toEqual(["m-main"]);
        expect(harness.openHolds).toBe(0);
      }
    } finally {
      await harness.close();
    }

    const moderatedCalls: string[] = [];
    const moderatedHarness = makeGatewayHarness({
      channels: [
        { id: "ch-1", name: "strict-provider" },
        { id: "ch-2", name: "alt-provider" },
      ],
      models: [
        {
          name: "chat-main",
          operations: ["chat"],
          routing_strategy: "WEIGHTED",
          max_output_tokens: 1024,
          enabled: true,
        },
        {
          name: "chat-alt",
          operations: ["chat"],
          routing_strategy: "WEIGHTED",
          max_output_tokens: 1024,
          enabled: true,
        },
      ],
      routes: [
        { id: "r-1", model_name: "chat-main", channel_id: "ch-1", upstream_model: "m-main" },
        { id: "r-2", model_name: "chat-alt", channel_id: "ch-2", upstream_model: "m-alt" },
      ],
      blockModeration: true,
      upstreamHandler(_url, body) {
        moderatedCalls.push(String(body.model));
        return new Response("{}", { status: 200 });
      },
    });
    try {
      const blocked = await moderatedHarness.callChat({
        model: "chat-main",
        content_policy_fallbacks: ["chat-alt"],
        messages: [{ role: "user", content: "blocked content" }],
      });
      expect(blocked.status).toBe(400);
      expect(moderatedCalls).toEqual([]);
      expect(moderatedHarness.openHolds).toBe(0);
    } finally {
      await moderatedHarness.close();
    }
  });

  test.each([false, true])(
    "property: a price ceiling can select either route of a shared channel during recovery=%s",
    async (recovering) => {
      let clock = 10_000;
      const router = new SmartRouter({ now: () => clock, failureThreshold: 1, baseOpenMs: 1_000 });
      if (recovering) {
        router.recordFailure("ch", "retryable");
        clock += 1_001;
      }
      const upstreamModels: unknown[] = [];
      const harness = makeGatewayHarness({
        router,
        channels: [{ id: "ch", name: "shared" }],
        models: [
          {
            name: "chat-model",
            operations: ["chat"],
            routing_strategy: "WEIGHTED",
            max_output_tokens: 1024,
            enabled: true,
          },
        ],
        routes: [
          {
            id: "expensive",
            model_name: "chat-model",
            channel_id: "ch",
            upstream_model: "expensive",
            priority: 20,
            customerRate: "10000000000",
          },
          {
            id: "affordable",
            model_name: "chat-model",
            channel_id: "ch",
            upstream_model: "affordable",
            priority: 10,
          },
        ],
        upstreamHandler(_url, body) {
          upstreamModels.push(body.model);
          return Response.json({
            id: "chatcmpl-affordable",
            object: "chat.completion",
            model: body.model,
            choices: [
              { index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" },
            ],
            usage: { prompt_tokens: 5, completion_tokens: 3 },
          });
        },
      });
      try {
        const response = await harness.callChat({
          model: "chat-model",
          provider: { max_price: { prompt: "0.002" } },
          messages: [{ role: "user", content: "hello" }],
        });
        expect(response.status, await response.text()).toBe(200);
        expect(upstreamModels).toEqual(["affordable"]);
        expect(harness.ledgerEvents).toEqual(["acquire", "commit"]);
        expect(harness.openHolds).toBe(0);
      } finally {
        await harness.close();
      }
    },
  );

  test("proactive concurrency and channel tpm_limit routing steers concurrent requests to idle peers without hitting channel_saturated", async () => {
    const seenChannels: string[] = [];
    let releaseSlow!: () => void;
    const slowStarted = new Promise<void>((resolve) => {
      releaseSlow = resolve;
    });
    let finishSlow!: () => void;
    const slowGate = new Promise<void>((resolve) => {
      finishSlow = resolve;
    });

    const harness = makeGatewayHarness({
      channels: [
        { id: "ch-busy", name: "busy-a", concurrency: 1, routing_policy: { tpm_limit: 400 } },
        { id: "ch-idle", name: "idle-b", concurrency: 4, routing_policy: { tpm_limit: 500_000 } },
      ],
      models: [
        {
          name: "chat-cap",
          operations: ["chat"],
          routing_strategy: "LEAST_LATENCY",
          max_output_tokens: 512,
          enabled: true,
        },
      ],
      routes: [
        { id: "r-busy", model_name: "chat-cap", channel_id: "ch-busy", upstream_model: "m-cap" },
        { id: "r-idle", model_name: "chat-cap", channel_id: "ch-idle", upstream_model: "m-cap" },
      ],
      async upstreamHandler(url) {
        const ch = url.pathname.split("/")[1]!;
        seenChannels.push(ch);
        if (ch === "ch-busy") {
          releaseSlow();
          await slowGate;
        }
        return new Response(
          JSON.stringify({
            id: `chatcmpl-${ch}`,
            object: "chat.completion",
            model: "m-cap",
            choices: [
              { index: 0, message: { role: "assistant", content: ch }, finish_reason: "stop" },
            ],
            usage: { prompt_tokens: 10, completion_tokens: 5 },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });
    try {
      harness.deps.router.recordSuccess("ch-busy", 10);
      harness.deps.router.recordSuccess("ch-idle", 80);

      const first = harness.callChat({
        model: "chat-cap",
        max_tokens: 290,
        messages: [{ role: "user", content: "hold concurrency slot on busy channel" }],
      });
      await slowStarted;

      const second = await harness.callChat({
        model: "chat-cap",
        max_tokens: 290,
        messages: [{ role: "user", content: "should bypass saturated busy channel directly" }],
      });
      expect(second.status, await second.clone().text()).toBe(200);
      expect(second.headers.get("x-gateway-channel")).toBe("idle-b");
      expect(second.headers.get("x-gateway-failover")).toBeNull();

      finishSlow();
      const firstResp = await first;
      expect(firstResp.status, await firstResp.clone().text()).toBe(200);
      expect(firstResp.headers.get("x-gateway-channel")).toBe("busy-a");

      const third = await harness.callChat({
        model: "chat-cap",
        max_tokens: 290,
        messages: [{ role: "user", content: "reuse the channel after exact token reconciliation" }],
      });
      expect(third.status, await third.clone().text()).toBe(200);
      expect(third.headers.get("x-gateway-channel")).toBe("busy-a");
      expect(third.headers.get("x-gateway-failover")).toBeNull();
      const fourth = await harness.callChat({
        model: "chat-cap",
        max_tokens: 400,
        messages: [{ role: "user", content: "actual spend leaves insufficient room" }],
      });
      expect(fourth.status, await fourth.clone().text()).toBe(200);
      expect(fourth.headers.get("x-gateway-channel")).toBe("idle-b");
      expect(fourth.headers.get("x-gateway-failover")).toBeNull();
      expect(seenChannels).toEqual(["ch-busy", "ch-idle", "ch-busy", "ch-idle"]);
      expect(harness.openHolds).toBe(0);
    } finally {
      await harness.close();
    }
  });
});
