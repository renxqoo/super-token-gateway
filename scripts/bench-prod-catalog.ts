import { builtinAdapterVersionId } from "../tests/fixtures/provider-adapters.ts";
import { seedMixedPlugins } from "./bench-mixed.ts";

export async function seedProductionBenchmarkCatalog({
  internalPorts,
  adminHeaders,
  mockPorts,
  baseEnv,
  maxInFlight,
  mockNodes,
  upstreamDelayMs,
  longStreamMs,
  isMixed,
  billingAccountCount,
  webhookOverlapBytes,
  keySpendLimitAtoms,
  keySpendWindow,
}: {
  internalPorts: number[];
  adminHeaders: { authorization: string; "content-type": string };
  mockPorts: number[];
  baseEnv: Record<string, string>;
  maxInFlight: number;
  mockNodes: number;
  upstreamDelayMs: number;
  longStreamMs: 5000 | 2500;
  isMixed: boolean;
  billingAccountCount: number;
  webhookOverlapBytes: number | null;
  keySpendLimitAtoms?: string | undefined;
  keySpendWindow?: "DAILY" | "MONTHLY" | "LIFETIME";
}) {
  const callInternal = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`http://127.0.0.1:${internalPorts[0]}${path}`, {
      method,
      headers: adminHeaders,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    if (!res.ok) throw new Error(`Internal ${path} failed: ${res.status} ${await res.text()}`);
    return (await res.json()) as Record<string, unknown>;
  };

  const acc = await callInternal("PUT", "/internal/v1/upstream-accounts", { name: "bprod-acc" });
  await callInternal("POST", `/internal/v1/upstream-accounts/${acc.id}/recharges`, {
    currency: "USD",
    external_ref: "bprod-sup-1",
    amount_atoms: "100000000000000",
  });
  async function provisionChannel(name: string, port: number, apiKey: string) {
    const config = {
      account_id: acc.id,
      name,
      adapter_version_id: builtinAdapterVersionId("openai"),
      base_url: `http://127.0.0.1:${port}/openai`,
      rpm: 10_000_000,
      concurrency: Math.max(10_000, maxInFlight),
    };
    const { id } = await callInternal("PUT", "/internal/v1/channels", {
      ...config,
      api_key: apiKey,
    });
    const probe = await callInternal("POST", `/internal/v1/channels/${id}/probe`, {
      mode: "models",
      verify_connection: true,
    });
    if (!probe.verified_connection_revision) {
      throw new Error(`Benchmark channel ${name} failed verification (HTTP ${probe.http_status})`);
    }
    return callInternal("PUT", "/internal/v1/channels", {
      ...config,
      id,
      state: "ACTIVE",
      expected_connection_revision: probe.verified_connection_revision,
    });
  }

  const primaryChannels = [];
  for (const [idx, port] of mockPorts.entries()) {
    const name = idx === 0 ? "bprod-primary" : `bprod-primary-${idx + 1}`;
    primaryChannels.push(await provisionChannel(name, port, `sk-bprod-p-${idx}`));
  }
  const chPrimary = primaryChannels[0]!;
  const chBackup = await provisionChannel("bprod-backup", mockPorts[0]!, "sk-bprod-b");

  await callInternal("PUT", "/internal/v1/models", {
    name: "bprod-fast",
    operations: ["chat"],
    routing_strategy: mockNodes > 1 ? "ROUND_ROBIN" : "WEIGHTED",
    max_output_tokens: 64,
  });
  for (const name of ["bprod-long", "bprod-failover"]) {
    await callInternal("PUT", "/internal/v1/models", {
      name,
      operations: ["chat"],
      max_output_tokens: 64,
    });
  }
  const custPrice = await callInternal("POST", "/internal/v1/prices", {
    side: "CUSTOMER",
    currency: "USD",
    rates: {
      input_tokens: { numerator: "10", denominator: "1" },
      cached_input_tokens: { numerator: "5", denominator: "1" },
      output_tokens: { numerator: "20", denominator: "1" },
    },
    ceilings: { input_tokens: "1000", cached_input_tokens: "1000", output_tokens: "64" },
  });
  const supPrice = await callInternal("POST", "/internal/v1/prices", {
    side: "SUPPLIER",
    currency: "USD",
    rates: {
      input_tokens: { numerator: "2", denominator: "1" },
      cached_input_tokens: { numerator: "1", denominator: "1" },
      output_tokens: { numerator: "4", denominator: "1" },
    },
    ceilings: { input_tokens: "1000", cached_input_tokens: "1000", output_tokens: "64" },
  });

  for (const ch of primaryChannels) {
    await callInternal("PUT", "/internal/v1/routes", {
      model_name: "bprod-fast",
      channel_id: ch.id,
      upstream_model: "bprod-fast-up",
      operation_allowlist: ["chat"],
      billing_price_id: custPrice.id,
      cost_version_id: supPrice.id,
    });
  }
  await callInternal("PUT", "/internal/v1/routes", {
    model_name: "bprod-long",
    channel_id: chPrimary.id,
    upstream_model: "bprod-long-up",
    operation_allowlist: ["chat"],
    billing_price_id: custPrice.id,
    cost_version_id: supPrice.id,
  });
  await callInternal("PUT", "/internal/v1/routes", {
    model_name: "bprod-failover",
    channel_id: chPrimary.id,
    upstream_model: "bprod-broken-up",
    operation_allowlist: ["chat"],
    priority: 10,
    billing_price_id: custPrice.id,
    cost_version_id: supPrice.id,
    retry_policy: { max_attempts: 2 },
  });
  await callInternal("PUT", "/internal/v1/routes", {
    model_name: "bprod-failover",
    channel_id: chBackup.id,
    upstream_model: "bprod-fast-up",
    operation_allowlist: ["chat"],
    priority: 5,
    billing_price_id: custPrice.id,
    cost_version_id: supPrice.id,
    retry_policy: { max_attempts: 2 },
  });

  if (upstreamDelayMs > 0) {
    for (const port of mockPorts) {
      await fetch(`http://127.0.0.1:${port}/__control/scenarios`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${baseEnv.MOCK_CONTROL_TOKEN}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model: "bprod-fast-up",
          scenario: { headerDelayMs: upstreamDelayMs },
        }),
      });
    }
  }
  await fetch(`http://127.0.0.1:${mockPorts[0]}/__control/scenarios`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${baseEnv.MOCK_CONTROL_TOKEN}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: "bprod-long-up",
      scenario: { repeat: 8, streamDurationMs: longStreamMs },
    }),
  });
  await fetch(`http://127.0.0.1:${mockPorts[0]}/__control/scenarios`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${baseEnv.MOCK_CONTROL_TOKEN}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: "bprod-broken-up",
      scenario: { status: 503 },
    }),
  });

  const mixedPlugins = isMixed
    ? await seedMixedPlugins({
        callInternal,
        mockPort: mockPorts[0]!,
        mockToken: baseEnv.MOCK_CONTROL_TOKEN!,
        channelId: chPrimary.id,
        billingPriceId: custPrice.id,
        costVersionId: supPrice.id,
        webhookOverlapBytes,
      })
    : null;

  const keys: string[] = [];
  for (let i = 0; i < billingAccountCount; i++) {
    const p = await callInternal("PUT", "/internal/v1/billing-accounts", {
      name: `bprod-p-${i}`,
      currency: "USD",
      rpm: 10_000_000,
      tpm: 1_000_000_000,
      concurrency: Math.max(5000, maxInFlight),
    });
    const k = await callInternal("PUT", "/internal/v1/api-keys", {
      billing_account_id: p.id,
      name: `k-${i}`,
      ...(keySpendLimitAtoms !== undefined
        ? {
            spend_limit_atoms: keySpendLimitAtoms,
            spend_limit_window: keySpendWindow ?? "DAILY",
          }
        : {}),
    });
    await callInternal("POST", `/internal/v1/wallets/${p.id}/credits`, {
      currency: "USD",
      external_ref: `bprod-c-${i}`,
      amount_atoms: "1000000000000",
      kind: "CASH",
    });
    keys.push(String(k.key));
  }

  return { keys, callInternal, mixedPlugins };
}
