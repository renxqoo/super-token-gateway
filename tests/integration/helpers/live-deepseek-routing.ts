import { expect } from "bun:test";
import type { createGatewayRuntime } from "@gateway/gateway";
import { createDatabase } from "@gateway/ledger";
import { decrypt } from "@gateway/runtime";
import { createMockApp, type Scenario } from "../../../apps/mock-providers/src/app.ts";
import {
  internalCall,
  makeUsdProviderPrice,
  startMockUpstream,
} from "../intelligent-routing-fixture.ts";

type Runtime = ReturnType<typeof createGatewayRuntime>;

export function liveCatalogUrl() {
  const url = new URL(process.env.DATABASE_URL ?? "");
  if (!new Set(["127.0.0.1", "localhost", "[::1]"]).has(url.hostname))
    throw new Error("Live DeepSeek routing requires a loopback catalog database");
  return url;
}

export async function readDeepSeekChannel(model: string) {
  const db = createDatabase(liveCatalogUrl().href, 1);
  try {
    const configured = await db<
      {
        id: string;
        base_url: string;
        secret_ciphertext: string;
        provider_config: object;
        adapter_config: object;
        adapter_overrides: object;
        request_policy: object;
      }[]
    >`
      SELECT channel.id::text, channel.base_url, channel.secret_ciphertext, plugin.provider_config,
             channel.adapter_config, route.adapter_overrides, route.request_policy
      FROM public.routes AS route
      JOIN public.channels AS channel ON channel.id = route.channel_id
      JOIN public.plugins AS plugin ON plugin.id = channel.adapter_version_id
      JOIN public.upstream_accounts AS account ON account.id = channel.account_id
      WHERE route.enabled AND route.model_name = ${model} AND route.upstream_model = ${model}
        AND 'chat' = ANY(route.operation_allowlist) AND channel.state = 'ACTIVE' AND account.state = 'ACTIVE'
        AND plugin.kind = 'DECLARATIVE' AND plugin.enabled
        AND channel.base_url IN ('https://api.deepseek.com', 'https://api.deepseek.com/')
    `;
    if (configured.length !== 1)
      throw new Error(
        "Use a model with exactly one active official DeepSeek Chat route in the local catalog",
      );
    const { secret_ciphertext, ...channel } = configured[0]!;
    const key = process.env.ENCRYPTION_KEY;
    if (!key) throw new Error("ENCRYPTION_KEY for the local catalog is required");
    return { ...channel, secret: decrypt(secret_ciphertext, key, channel.id) };
  } finally {
    await db.close();
  }
}

export function liveAdmin(runtime: Runtime) {
  return async (method: string, path: string, body?: unknown) => {
    const result = await internalCall(
      runtime.internalApp,
      method,
      "/internal/v1" + path,
      body,
      runtime.db,
    );
    expect(result.status, `${method} ${path}`).toBe(path === "/prices" ? 201 : 200);
    return result.data;
  };
}

export const liveOutputTokens = 24;
export const liveRequestCap = 18;

export async function seedDirectDeepSeek(runtime: Runtime, model: string) {
  const configured = await readDeepSeekChannel(model);
  const admin = liveAdmin(runtime);
  const name = "live-direct-" + crypto.randomUUID();
  const plugin = await admin("PUT", "/plugins", {
    name: "live-deepseek-fixture",
    version: "1",
    kind: "DECLARATIVE",
    capability: "PROVIDER",
    provider_config: configured.provider_config,
  });
  await admin("POST", "/plugin-releases", {
    id: crypto.randomUUID(),
    expected_epoch: runtime.snapshot.get().epoch,
    targets: [{ plugin_id: plugin.id }],
  });
  const customer = await admin("PUT", "/billing-accounts", { name, currency: "USD" });
  await admin("POST", `/wallets/${customer.id}/credits`, {
    currency: "USD",
    external_ref: name,
    amount_atoms: "1000000000000",
    kind: "CASH",
  });
  const key = await admin("PUT", "/api-keys", { billing_account_id: customer.id, name });
  const account = await admin("PUT", "/upstream-accounts", { name });
  await admin("POST", `/upstream-accounts/${account.id}/recharges`, {
    currency: "USD",
    external_ref: name,
    amount_atoms: "1000000000000",
  });
  const channel = await admin("PUT", "/channels", {
    account_id: account.id,
    adapter_version_id: plugin.id,
    name,
    base_url: configured.base_url,
    api_key: configured.secret,
    adapter_config: configured.adapter_config,
    rpm: 60,
    concurrency: 2,
  });
  const customerPrice = await admin(
    "POST",
    "/prices",
    makeUsdProviderPrice("CUSTOMER", "2", "1", "3"),
  );
  const supplierPrice = await admin(
    "POST",
    "/prices",
    makeUsdProviderPrice("SUPPLIER", "2", "1", "3"),
  );
  await admin("PUT", "/models", {
    name,
    operations: ["chat"],
    max_output_tokens: liveOutputTokens,
  });
  await admin("PUT", "/routes", {
    model_name: name,
    channel_id: channel.id,
    upstream_model: model,
    operation_allowlist: ["chat"],
    billing_price_id: customerPrice.id,
    cost_version_id: supplierPrice.id,
    adapter_overrides: configured.adapter_overrides,
    request_policy: configured.request_policy,
  });
  return { model: name, apiKey: String(key.key), channelId: String(channel.id) };
}

export function listenLiveGateway(runtime: Runtime) {
  return Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 30,
    fetch: (request) => runtime.fetchPublic(request, { getPeerAddress: () => "127.0.0.1" }),
  });
}

export function liveChat(
  origin: URL,
  apiKey: string,
  payload: Record<string, unknown>,
  signal?: AbortSignal,
) {
  return fetch(new URL("/v1/chat/completions", origin), {
    method: "POST",
    headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
    body: JSON.stringify(payload),
    redirect: "error",
    signal: AbortSignal.any([AbortSignal.timeout(20_000), ...(signal ? [signal] : [])]),
  });
}

export const smallChat = {
  messages: [{ role: "user", content: "Reply only with the word OK." }],
  max_completion_tokens: liveOutputTokens,
};

type Fault = (request: Request) => Response | Promise<Response>;

export function liveRelay(origin: URL, direct: Awaited<ReturnType<typeof seedDirectDeepSeek>>) {
  const calls: { requestId: string | null; status: number }[] = [];
  let sent = 0;
  const send = async (payload: Record<string, unknown>, signal?: AbortSignal) => {
    if (sent >= liveRequestCap) throw new Error("Live DeepSeek request budget exhausted");
    const body = { ...payload, model: direct.model };
    if (Buffer.byteLength(JSON.stringify(body)) > 2048)
      throw new Error("Live DeepSeek sample must fit in 2 KiB");
    sent++;
    const response = await liveChat(origin, direct.apiKey, body, signal);
    calls.push({
      requestId: response.headers.get("x-request-id"),
      status: response.status,
    });
    return response;
  };
  const mock = (label: string, fault?: Fault, scenario?: Scenario) => {
    const synthetic = createMockApp(crypto.randomUUID());
    if (scenario) synthetic.scenarios.set("m", scenario);
    const upstream = startMockUpstream(label, async (request) => {
      if (request.method === "GET") return synthetic.app.fetch(request);
      if (fault) return fault(request);
      if (scenario) return synthetic.app.fetch(request);
      const payload = (await request.json()) as Partial<typeof smallChat> & {
        max_tokens?: number;
        stream?: boolean;
      };
      const response = await send(
        {
          messages: payload.messages,
          stream: payload.stream === true,
          max_completion_tokens: Math.min(
            payload.max_completion_tokens ?? payload.max_tokens ?? liveOutputTokens,
            liveOutputTokens,
          ),
        },
        request.signal,
      );
      const headers = new Headers();
      for (const name of ["content-type", "retry-after"]) {
        const value = response.headers.get(name);
        if (value) headers.set(name, value);
      }
      return new Response(response.body, { status: response.status, headers });
    });
    return {
      ...upstream,
      setFault: (next?: Fault) => {
        fault = next;
      },
    };
  };
  return { mock, send, calls, sent: () => sent };
}
