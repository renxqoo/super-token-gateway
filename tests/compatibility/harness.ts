import { expect } from "bun:test";
import {
  auditBillingConservation,
  createRedisQuotaGuard,
  creditTopup,
  type QuotaGuard,
} from "@gateway/billing";
import type { ChannelRoutingPolicy, ModelPricingRates } from "@gateway/contracts";
import { fastUuidV7 } from "@gateway/db";
import type { SettlementCurrency } from "@gateway/kernel";
import { encryptWithKeyring, parseEncryptionKeyring, verifier } from "@gateway/runtime";
import type { SQL } from "bun";
import {
  createGatewayApp,
  loadGatewayConfig,
  type GatewayInstance,
} from "../../apps/gateway/src/index.ts";
import { createMockApp } from "../../apps/mock-providers/src/app.ts";
import { startIsolatedPgRedis, waitFor } from "../integration/v6-test-infra.ts";

const ENCRYPTION_KEYS_RAW = "v1:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const KEY_PEPPER = "v6-compatibility-pepper";

export type AuthMode =
  | { readonly kind: "bearer"; readonly key: string }
  | { readonly kind: "x-api-key"; readonly key: string }
  | { readonly kind: "x-goog-api-key"; readonly key: string }
  | { readonly kind: "query"; readonly key: string };

export type ParsedSseEvent = {
  readonly event: string;
  readonly data: string;
  readonly json?: Record<string, unknown> | undefined;
};

export type UsageChargeRow = {
  readonly id: string;
  readonly request_id: string;
  readonly organization_id: string;
  readonly api_key_id: string;
  readonly model_id: string;
  readonly channel_id: string | null;
  readonly channel_key_id: string | null;
  readonly operation: string;
  readonly status: string;
  readonly input_tokens: string;
  readonly output_tokens: string;
  readonly cache_read_tokens: string;
  readonly cache_write_5m_tokens: string;
  readonly cache_write_1h_tokens: string;
  readonly reasoning_tokens: string;
  readonly media_units: string;
  readonly customer_currency: string;
  readonly customer_cost_atoms: string;
  readonly supplier_cost_usd_atoms: string;
  readonly error_code: string | null;
};

export type SeededOrg = {
  readonly orgId: string;
  readonly keyId: string;
  readonly rawKey: string;
  readonly keyHash: string;
};

export type SeededChannel = {
  readonly channelId: string;
  readonly name: string;
  readonly keyIds: readonly string[];
  readonly keySecrets: readonly string[];
};

export type SeededModel = {
  readonly modelId: string;
  readonly publicId: string;
};

export function parseSseEvents(rawText: string): ParsedSseEvent[] {
  const normalized = rawText.replace(/\r\n/g, "\n");
  const blocks = normalized.split("\n\n").filter((b) => b.trim().length > 0);
  const events: ParsedSseEvent[] = [];
  for (const block of blocks) {
    let event = "message";
    const dataLines: string[] = [];
    for (const line of block.split("\n")) {
      if (line.startsWith(":")) continue;
      const colon = line.indexOf(":");
      const field = colon < 0 ? line : line.slice(0, colon);
      const rawVal = colon < 0 ? "" : line.slice(colon + 1);
      const val = rawVal.startsWith(" ") ? rawVal.slice(1) : rawVal;
      if (field === "event") event = val;
      else if (field === "data") dataLines.push(val);
    }
    if (dataLines.length === 0) continue;
    const data = dataLines.join("\n");
    let json: Record<string, unknown> | undefined;
    if (data !== "[DONE]") {
      try {
        const parsed: unknown = JSON.parse(data);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          json = parsed as Record<string, unknown>;
        }
      } catch {}
    }
    events.push({ event, data, ...(json ? { json } : {}) });
  }
  return events;
}

export async function createCompatibilityHarness(suiteName: string) {
  const safeName = suiteName.replace(/[^a-z0-9_]/gi, "_").toLowerCase();
  const redisPrefix = `stg_compat_${safeName}_${crypto.randomUUID().slice(0, 6)}`;
  const infra = await startIsolatedPgRedis({
    prefix: `/tmp/stg-compat-${safeName}-`,
    pgUser: `stg_${safeName.slice(0, 20)}`,
    dbName: `stg_compat_${safeName.slice(0, 20)}`,
  });
  const db: SQL = infra.db;
  const quotaGuard: QuotaGuard = createRedisQuotaGuard(infra.redisUrl, {
    keyPrefix: redisPrefix,
    defaultGwId: `gw-compat-${safeName}`,
  });
  await waitFor(async () => ((await quotaGuard.ping()) ? true : null), 3_000);

  const mock = createMockApp("compat-ctrl-secret");
  const mockServer = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: mock.app.fetch });
  const mockPort = mockServer.port!;
  const keyring = parseEncryptionKeyring(ENCRYPTION_KEYS_RAW);

  const gwConfig = loadGatewayConfig({
    DATABASE_URL: infra.databaseUrl,
    REDIS_URL: infra.redisUrl,
    REDIS_KEY_PREFIX: redisPrefix,
    ENCRYPTION_KEYS: ENCRYPTION_KEYS_RAW,
    KEY_PEPPER,
    ALLOW_PRIVATE_UPSTREAM: "1",
    ADAPTIVE_LOW_FLUSH_MS: "1",
    ADAPTIVE_HIGH_FLUSH_MS: "2",
    SNAPSHOT_REFRESH_MS: "60000",
    GATEWAY_INSTANCE_ID: `gw-compat-${safeName}`,
  });
  const gateway: GatewayInstance = createGatewayApp({ db, config: gwConfig, quotaGuard });
  await gateway.start();
  const gatewayServer = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: gateway.app.fetch });
  const gatewayBaseUrl = `http://127.0.0.1:${gatewayServer.port}`;

  let orgSeq = 0;

  async function seedOrg(opts?: {
    currency?: SettlementCurrency;
    topupAtoms?: bigint;
    spendLimitAtoms?: bigint;
    spendLimitWindow?: "DAILY" | "MONTHLY" | "LIFETIME";
    allowedModels?: readonly string[];
  }): Promise<SeededOrg> {
    const n = ++orgSeq;
    const currency = opts?.currency ?? "USD";
    const topupAtoms = opts?.topupAtoms ?? 50_000_000_000n;
    const orgId = fastUuidV7();
    const keyId = fastUuidV7();
    const rawKey = `sk-compat-${safeName}-${n}-${crypto.randomUUID().slice(0, 8)}`;
    const keyHash = verifier(rawKey, KEY_PEPPER);

    await db`
      INSERT INTO public.organizations (id, slug, name, settlement_currency, referral_code)
      VALUES (${orgId}::uuid, ${`org-${safeName}-${n}`}, ${`Org ${n}`}, ${currency}, ${`ref-${n}-${orgId.slice(-6)}`})
    `;
    await db`
      INSERT INTO public.wallets (organization_id, currency)
      VALUES (${orgId}::uuid, ${currency})
    `;
    await db`
      INSERT INTO public.api_keys (
        id, organization_id, name, key_prefix, key_hash,
        spend_limit_atoms, spend_limit_window, allowed_models
      )
      VALUES (
        ${keyId}::uuid, ${orgId}::uuid, ${`Key ${n}`}, ${rawKey.slice(0, 12)}, ${keyHash},
        ${opts?.spendLimitAtoms?.toString() ?? null}::bigint,
        ${opts?.spendLimitWindow ?? "LIFETIME"},
        ${opts?.allowedModels ? [...opts.allowedModels] : null}
      )
    `;
    if (topupAtoms > 0n) {
      await creditTopup(db, quotaGuard, {
        organizationId: orgId,
        cashAtoms: topupAtoms,
        idempotencyKey: `compat-seed-topup-${orgId}`,
      });
    }
    return { orgId, keyId, rawKey, keyHash };
  }

  async function seedChannel(opts: {
    name: string;
    providerPreset: string;
    baseUrlPath: string;
    routingPolicy?: ChannelRoutingPolicy;
    costMultiplierBps?: number;
    priority?: number;
    weight?: number;
    keys: readonly { label: string; secret: string; weight?: number }[];
  }): Promise<SeededChannel> {
    const channelId = fastUuidV7();
    const baseUrl = `http://127.0.0.1:${mockPort}${opts.baseUrlPath}`;
    await db`
      INSERT INTO public.channels (
        id, name, provider_preset, base_url, routing_policy, cost_multiplier_bps, priority, weight
      )
      VALUES (
        ${channelId}::uuid,
        ${opts.name},
        ${opts.providerPreset},
        ${baseUrl},
        ${db.json(opts.routingPolicy ?? {})},
        ${opts.costMultiplierBps ?? 10_000},
        ${opts.priority ?? 100},
        ${opts.weight ?? 100}
      )
    `;
    const keyIds: string[] = [];
    const keySecrets: string[] = [];
    for (const k of opts.keys) {
      const keyId = fastUuidV7();
      const encrypted = encryptWithKeyring(k.secret, keyring, `channel_key:${channelId}:${keyId}`);
      await db`
        INSERT INTO public.channel_keys (
          id, channel_id, label, encrypted_secret, secret_hint, weight
        )
        VALUES (
          ${keyId}::uuid,
          ${channelId}::uuid,
          ${k.label},
          ${encrypted},
          ${`...${k.secret.slice(-4)}`},
          ${k.weight ?? 100}
        )
      `;
      keyIds.push(keyId);
      keySecrets.push(k.secret);
    }
    return { channelId, name: opts.name, keyIds, keySecrets };
  }

  async function seedModel(opts: {
    publicId: string;
    displayName: string;
    providerFamily: string;
    capabilities: readonly string[];
    contextWindow?: number;
    maxOutputTokens?: number;
    routes: readonly {
      channelId: string;
      upstreamModelId?: string;
      priority?: number;
      weight?: number;
    }[];
    supplierRatesUsd: ModelPricingRates;
    customerRatesUsd: ModelPricingRates;
    customerRatesPoints?: ModelPricingRates | null;
  }): Promise<SeededModel> {
    const modelId = fastUuidV7();
    await db`
      INSERT INTO public.models (
        id, public_id, display_name, provider_family, capabilities, context_window, max_output_tokens
      )
      VALUES (
        ${modelId}::uuid,
        ${opts.publicId},
        ${opts.displayName},
        ${opts.providerFamily},
        ${[...opts.capabilities]},
        ${opts.contextWindow ?? 128_000},
        ${opts.maxOutputTokens ?? 16_384}
      )
    `;
    for (const r of opts.routes) {
      await db`
        INSERT INTO public.model_routes (
          id, model_id, channel_id, upstream_model_id, priority, weight
        )
        VALUES (
          ${fastUuidV7()}::uuid,
          ${modelId}::uuid,
          ${r.channelId}::uuid,
          ${r.upstreamModelId ?? opts.publicId},
          ${r.priority ?? 100},
          ${r.weight ?? 100}
        )
      `;
    }
    await db`
      INSERT INTO public.pricing_catalog (
        id, model_id, version, effective_from,
        supplier_rates_usd, customer_rates_usd, customer_rates_points, source
      )
      VALUES (
        ${fastUuidV7()}::uuid,
        ${modelId}::uuid,
        1,
        now() - INTERVAL '1 hour',
        ${db.json(opts.supplierRatesUsd)},
        ${db.json(opts.customerRatesUsd)},
        ${opts.customerRatesPoints ? db.json(opts.customerRatesPoints) : null},
        'MANUAL'
      )
    `;
    return { modelId, publicId: opts.publicId };
  }

  async function reloadCatalog(): Promise<void> {
    await gateway.deps.snapshotStore.reload();
  }

  function postJson(
    path: string,
    body: Record<string, unknown>,
    opts: {
      auth: AuthMode;
      headers?: Record<string, string>;
      signal?: AbortSignal;
    },
  ): Promise<Response> {
    const url = new URL(`${gatewayBaseUrl}${path}`);
    const headers: Record<string, string> = {
      "content-type": "application/json",
      ...opts.headers,
    };
    if (opts.auth.kind === "bearer") {
      headers.authorization = `Bearer ${opts.auth.key}`;
    } else if (opts.auth.kind === "x-api-key") {
      headers["x-api-key"] = opts.auth.key;
    } else if (opts.auth.kind === "x-goog-api-key") {
      headers["x-goog-api-key"] = opts.auth.key;
    } else {
      url.searchParams.set("key", opts.auth.key);
    }
    return fetch(url.toString(), {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      ...(opts.signal ? { signal: opts.signal } : {}),
    });
  }

  async function waitForChargeByRequestId(requestId: string): Promise<UsageChargeRow> {
    return waitFor(async () => {
      const [row] = await db<UsageChargeRow[]>`
        SELECT
          id, request_id, organization_id, api_key_id, model_id, channel_id, channel_key_id,
          operation, status,
          input_tokens::text, output_tokens::text, cache_read_tokens::text,
          cache_write_5m_tokens::text, cache_write_1h_tokens::text,
          reasoning_tokens::text, media_units::text,
          customer_currency, customer_cost_atoms::text, supplier_cost_usd_atoms::text,
          error_code
        FROM public.usage_charges
        WHERE request_id = ${requestId}::uuid
        LIMIT 1
      `;
      return row ?? null;
    });
  }

  async function waitForLatestSettledCharge(orgId: string): Promise<UsageChargeRow> {
    return waitFor(async () => {
      const [row] = await db<UsageChargeRow[]>`
        SELECT
          id, request_id, organization_id, api_key_id, model_id, channel_id, channel_key_id,
          operation, status,
          input_tokens::text, output_tokens::text, cache_read_tokens::text,
          cache_write_5m_tokens::text, cache_write_1h_tokens::text,
          reasoning_tokens::text, media_units::text,
          customer_currency, customer_cost_atoms::text, supplier_cost_usd_atoms::text,
          error_code
        FROM public.usage_charges
        WHERE organization_id = ${orgId}::uuid AND status = 'SETTLED'
        ORDER BY created_at DESC
        LIMIT 1
      `;
      return row ?? null;
    });
  }

  async function countChargesForOrg(orgId: string): Promise<number> {
    const [row] = await db<{ cnt: string }[]>`
      SELECT count(*)::text AS cnt FROM public.usage_charges
      WHERE organization_id = ${orgId}::uuid
    `;
    return Number(row?.cnt ?? "0");
  }

  async function getWalletCashAtoms(orgId: string): Promise<bigint> {
    const [row] = await db<{ cash_atoms: string }[]>`
      SELECT cash_atoms::text FROM public.wallets WHERE organization_id = ${orgId}::uuid
    `;
    return BigInt(row?.cash_atoms ?? "0");
  }

  async function assertNoLeakedHolds(orgId: string): Promise<void> {
    await waitFor(async () => {
      const state = await quotaGuard.inspectOrgState(orgId);
      if (!state) return true;
      return state.reservedAtoms === 0n && state.holdsCount === 0 ? true : null;
    }, 5_000);
    const state = await quotaGuard.inspectOrgState(orgId);
    expect(state?.reservedAtoms ?? 0n).toBe(0n);
    expect(state?.holdsCount ?? 0).toBe(0);
  }

  async function assertConserved(): Promise<void> {
    const report = await auditBillingConservation(db, quotaGuard);
    expect(report.violations).toEqual([]);
    expect(report.ok).toBe(true);
  }

  function resetMock(): void {
    mock.scenarios.clear();
    mock.keyScenarios.clear();
    mock.kvCache.clear();
    mock.stats.requests = 0;
    mock.stats.cancellations = 0;
    mock.stats.bytes = 0;
    mock.stats.countTokensRequests = 0;
    mock.stats.requestsByKey = {};
    mock.stats.lastRequestBody = null;
    mock.stats.lastRequestHeaders = null;
  }

  async function stop(): Promise<void> {
    gatewayServer.stop(true);
    await gateway.close().catch(() => undefined);
    mockServer.stop(true);
    await quotaGuard.close().catch(() => undefined);
    await infra.stop();
  }

  return {
    db,
    quotaGuard,
    gateway,
    gatewayBaseUrl,
    mock,
    mockPort,
    seedOrg,
    seedChannel,
    seedModel,
    reloadCatalog,
    postJson,
    waitForChargeByRequestId,
    waitForLatestSettledCharge,
    countChargesForOrg,
    getWalletCashAtoms,
    assertNoLeakedHolds,
    assertConserved,
    resetMock,
    stop,
  };
}
