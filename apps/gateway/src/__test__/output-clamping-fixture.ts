import { getBuiltinProvider } from "@gateway/plugin-engine";
import { createKey } from "@gateway/runtime";
import type { ChannelRecord, RouteRecord } from "@gateway/ledger";
import { handleInferenceRequest } from "../proxy.ts";
import { makeApiKey, makeBillingAccount, makeFakeDeps, makeSnapshot } from "./proxy-fixture.ts";

function addBuiltinPlugin(snap: ReturnType<typeof makeSnapshot>, name: string) {
  const id = crypto.randomUUID();
  const builtin = getBuiltinProvider(name)!;
  snap.plugins.set(id, {
    id,
    name: builtin.name,
    version: builtin.version,
    capability: "PROVIDER",
    kind: "DECLARATIVE",
    builtin: true,
    digest: builtin.digest,
    wasm_bytes: null,
    webhook_config: null,
    provider_config: builtin.provider_config,
    signature: null,
    signing_key_id: null,
    manifest: {},
    enabled: true,
  });
  return id;
}

export function makeGatewayFixture(options: {
  model: string;
  maxOutputTokens: number;
  provider?: string;
  customerRates: Record<string, { numerator: string; denominator: string }>;
  supplierRates: Record<string, { numerator: string; denominator: string }>;
  supplierCurrency?: string;
  baseUrl?: string;
  requestPolicy?: Record<string, unknown>;
}) {
  const provider = options.provider ?? "anthropic";
  const ba = makeBillingAccount(crypto.randomUUID(), 10);
  const rawKey = createKey();
  const apiKey = makeApiKey(rawKey, ba.id);
  const snap = makeSnapshot(1, [ba], [apiKey]);
  const pluginId = addBuiltinPlugin(snap, provider);
  const accountId = crypto.randomUUID();
  const channelId = crypto.randomUUID();
  snap.accounts.set(accountId, { id: accountId, name: "up-1", state: "ACTIVE", revision: "1" });
  snap.channels.set(channelId, {
    id: channelId,
    account_id: accountId,
    name: `ch-${provider}`,
    kind: provider,
    base_url: options.baseUrl ?? "http://127.0.0.1",
    secret_ciphertext: "",
    provider_plugin_id: pluginId,
    adapter_config: {},
    rpm: 1000,
    concurrency: 100,
    enabled: true,
    routing_policy: {},
    config_revision: 1,
  });
  const custPriceId = crypto.randomUUID();
  const supPriceId = crypto.randomUUID();
  snap.prices.set(custPriceId, {
    id: custPriceId,
    side: "CUSTOMER",
    currency: "USD",
    basis: "PROVIDER_USAGE",
    rates: options.customerRates,
    ceilings: { output_tokens: String(options.maxOutputTokens) },
    source_digest: "test-c",
  });
  snap.prices.set(supPriceId, {
    id: supPriceId,
    side: "SUPPLIER",
    currency: options.supplierCurrency ?? "USD",
    basis: "PROVIDER_USAGE",
    rates: options.supplierRates,
    ceilings: { output_tokens: String(options.maxOutputTokens) },
    source_digest: "test-s",
  });
  snap.models.set(options.model, {
    name: options.model,
    operations: ["chat", "messages", "gemini", "responses"],
    routing_strategy: "WEIGHTED",
    max_output_tokens: options.maxOutputTokens,
    enabled: true,
  });
  const route: RouteRecord = {
    id: crypto.randomUUID(),
    model_name: options.model,
    channel_id: channelId,
    upstream_model: options.model,
    operations: ["chat", "messages", "gemini", "responses"],
    priority: 100,
    weight: 1,
    billing_price_id: custPriceId,
    cost_version_id: supPriceId,
    request_policy: options.requestPolicy ?? {},
    adapter_overrides: {},
    plugin_pipeline: [],
    retry_policy: {},
    enabled: true,
  };
  snap.routesByModel.set(options.model, [route]);
  return { snap, rawKey, channelId, custPriceId, supPriceId, route };
}

export function okMessageJson(id: string, model: string, inputTokens = 5, outputTokens = 5) {
  return {
    fast: true as const,
    status: 200,
    contentType: "application/json",
    headers: { "content-type": "application/json" },
    body: new TextEncoder().encode(
      JSON.stringify({
        id,
        type: "message",
        role: "assistant",
        model,
        content: [{ type: "text", text: "ok" }],
        stop_reason: "end_turn",
        usage: { input_tokens: inputTokens, output_tokens: outputTokens },
      }),
    ),
  };
}

export function addBackupChannel(
  snap: ReturnType<typeof makeSnapshot>,
  template: ChannelRecord,
  overrides: Partial<ChannelRecord>,
) {
  const acct = crypto.randomUUID();
  const ch = crypto.randomUUID();
  snap.accounts.set(acct, {
    id: acct,
    name: `up-${ch.slice(0, 6)}`,
    state: "ACTIVE",
    revision: "1",
  });
  snap.channels.set(ch, { ...template, ...overrides, id: ch, account_id: acct });
  return ch;
}

export function postBudgetRequest(
  deps: ReturnType<typeof makeFakeDeps>,
  rawKey: string,
  body: Record<string, unknown>,
  operation: "chat" | "messages" = "messages",
) {
  const req = new Request(
    operation === "messages"
      ? "http://gateway.test/v1/messages"
      : "http://gateway.test/v1/chat/completions",
    {
      method: "POST",
      headers: { authorization: `Bearer ${rawKey}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    },
  );
  return handleInferenceRequest(
    {
      req: { raw: req, query: () => undefined },
      json: (value, status = 200, headers = {}) => Response.json(value, { status, headers }),
    },
    deps,
    operation,
  );
}
