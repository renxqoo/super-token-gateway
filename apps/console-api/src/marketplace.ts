import { inArray } from "drizzle-orm";
import { authenticateSession, requireBillingAccountAccess } from "./auth.ts";
import { priceVersionSnapshots, type ConsoleDrizzle } from "./db/schema.ts";
import type { GatewayClient } from "./gateway-client.ts";
import {
  resolveAccountPricingOverride,
  SERVICE_POINTS,
  type AccountPricingOverrideCandidate,
  type Pricing,
} from "@gateway/kernel";
import { nativeApiKeyHeaders, publicInferencePaths } from "@gateway/contracts";

export type MarketplaceOverrideRow = {
  id: string;
  modelName: string;
  operation: string;
  overrideKind: "EXACT_PRICE" | "MULTIPLIER";
  billingPriceId: string | null;
  multiplierNumerator: string | null;
  multiplierDenominator: string | null;
  enabled: boolean;
};

export type MarketplacePriceSnapshot = {
  side: "CUSTOMER" | "SUPPLIER";
  currency: string;
  rates: Pricing["rates"];
};

export async function readMarketplaceAccountPricing(
  orm: ConsoleDrizzle,
  gateway: GatewayClient,
  authHeader: string | undefined,
  billingAccountId: string | undefined,
): Promise<{
  overrides: MarketplaceOverrideRow[];
  exactPrices: Map<string, MarketplacePriceSnapshot>;
  accountCurrency?: string;
  pointsAccountId?: string;
}> {
  if (!billingAccountId) return { overrides: [], exactPrices: new Map() };
  const user = await authenticateSession(orm, authHeader, "CLIENT");
  const { billingAccount } = await requireBillingAccountAccess(orm, user.id, billingAccountId);
  if (billingAccount.currency === SERVICE_POINTS) {
    return {
      overrides: [],
      exactPrices: new Map(),
      accountCurrency: SERVICE_POINTS,
      ...(billingAccount.gatewaySynced && billingAccount.enabled
        ? { pointsAccountId: billingAccount.gatewayBillingAccountId }
        : {}),
    };
  }
  if (!billingAccount.gatewaySynced) {
    return { overrides: [], exactPrices: new Map(), accountCurrency: billingAccount.currency };
  }
  const { items } = await gateway.listPricingOverrides(billingAccount.gatewayBillingAccountId);
  const overrides = items
    .filter((row) => row.enabled)
    .map((row) => ({
      id: row.id,
      modelName: row.model_name,
      operation: row.operation,
      overrideKind: row.override_kind,
      billingPriceId: row.billing_price_id,
      multiplierNumerator: row.multiplier_numerator,
      multiplierDenominator: row.multiplier_denominator,
      enabled: row.enabled,
    }));
  const exactPriceIds = [
    ...new Set(
      overrides.flatMap((row) =>
        row.overrideKind === "EXACT_PRICE" && row.billingPriceId ? [row.billingPriceId] : [],
      ),
    ),
  ];
  const exactPrices = new Map<string, MarketplacePriceSnapshot>();
  if (exactPriceIds.length > 0) {
    const snaps = await orm
      .select({
        id: priceVersionSnapshots.id,
        side: priceVersionSnapshots.side,
        currency: priceVersionSnapshots.currency,
        rates: priceVersionSnapshots.rates,
      })
      .from(priceVersionSnapshots)
      .where(inArray(priceVersionSnapshots.id, exactPriceIds));
    for (const s of snaps) {
      exactPrices.set(s.id, { side: s.side, currency: s.currency, rates: s.rates });
    }
    for (const id of exactPriceIds) {
      if (!exactPrices.has(id)) exactPrices.set(id, await gateway.getPriceVersion(id));
    }
  }
  return { overrides, exactPrices, accountCurrency: billingAccount.currency };
}

export async function readPointQuotes(
  gateway: GatewayClient,
  models: string[],
  currency: string | undefined,
  accountId?: string,
) {
  const quotes = new Map<string, Pricing["rates"]>();
  if (currency !== SERVICE_POINTS) return quotes;
  for (let offset = 0; offset < models.length; offset += 200) {
    const { items } = await gateway.ext.pointQuotes(models.slice(offset, offset + 200), accountId);
    for (const item of items) quotes.set(`${item.model}\0${item.operation}`, item.rates);
  }
  return quotes;
}

type EffectiveMarketplacePricing = {
  currency: string;
  list_currency: string;
  list_rates: Pricing["rates"];
  effective_rates: Pricing["rates"];
  override_applied: {
    id: string;
    override_kind: "EXACT_PRICE" | "MULTIPLIER";
    multiplier_numerator: string | null;
    multiplier_denominator: string | null;
    billing_price_id: string | null;
  } | null;
};

export function resolveMarketplacePricing(input: {
  modelName: string;
  operation: string;
  currency: string;
  accountCurrency?: string | undefined;
  listRates: Pricing["rates"];
  overrides: readonly MarketplaceOverrideRow[];
  exactPricesById: ReadonlyMap<string, MarketplacePriceSnapshot>;
  pointQuote?: Pricing["rates"] | undefined;
}): EffectiveMarketplacePricing {
  if (input.accountCurrency === SERVICE_POINTS) {
    return {
      currency: SERVICE_POINTS,
      list_currency: input.currency,
      list_rates: input.listRates,
      effective_rates: input.pointQuote ?? {},
      override_applied: null,
    };
  }
  const accountCurrency = input.accountCurrency ?? input.currency;
  const sameUnitType = (accountCurrency === SERVICE_POINTS) === (input.currency === SERVICE_POINTS);
  const candidates: AccountPricingOverrideCandidate[] = input.overrides.map((o) => ({
    id: o.id,
    model_name: o.modelName,
    operation: o.operation,
    override_kind: o.overrideKind,
    billing_price_id: o.billingPriceId,
    multiplier_numerator: o.multiplierNumerator,
    multiplier_denominator: o.multiplierDenominator,
    enabled: o.enabled,
  }));
  const matched = resolveAccountPricingOverride({
    modelName: input.modelName,
    operation: input.operation,
    currency: accountCurrency,
    ...(sameUnitType ? { fallbackCurrency: input.currency } : {}),
    listRates: input.listRates,
    overrides: candidates,
    exactPricesById: input.exactPricesById,
  });

  if (matched.kind === "EXACT_PRICE") {
    return {
      currency: input.exactPricesById.get(matched.billing_price_id)!.currency,
      list_currency: input.currency,
      list_rates: input.listRates,
      effective_rates: matched.rates,
      override_applied: {
        id: matched.override_id,
        override_kind: "EXACT_PRICE",
        multiplier_numerator: null,
        multiplier_denominator: null,
        billing_price_id: matched.billing_price_id,
      },
    };
  }
  if (!sameUnitType) {
    return {
      currency: accountCurrency,
      list_currency: input.currency,
      list_rates: input.listRates,
      effective_rates: {},
      override_applied: null,
    };
  }
  if (matched.kind === "MULTIPLIER") {
    return {
      currency: input.currency,
      list_currency: input.currency,
      list_rates: input.listRates,
      effective_rates: matched.rates,
      override_applied: {
        id: matched.override_id,
        override_kind: "MULTIPLIER",
        multiplier_numerator: matched.multiplier_numerator,
        multiplier_denominator: matched.multiplier_denominator,
        billing_price_id: null,
      },
    };
  }
  return {
    currency: input.currency,
    list_currency: input.currency,
    list_rates: input.listRates,
    effective_rates: input.listRates,
    override_applied: null,
  };
}

export function buildSdkSnippets(
  gatewayPublicUrl: string,
  modelName: string,
  operations: string[],
) {
  const base = gatewayPublicUrl.replace(/\/+$/, "");
  const snippets: Record<string, string> = {};
  if (operations.includes("chat")) {
    snippets.curl = `curl ${base}${publicInferencePaths.chat} -H "Authorization: Bearer $GATEWAY_API_KEY" -H "Content-Type: application/json" -d '${JSON.stringify({ model: modelName, messages: [{ role: "user", content: "Hello" }] })}'`;
    snippets.openai_ts = `import OpenAI from "openai";\nconst client = new OpenAI({ baseURL: "${base}/v1", apiKey: process.env.GATEWAY_API_KEY });\nconst res = await client.chat.completions.create({ model: "${modelName}", messages: [{ role: "user", content: "Hello" }] });`;
    snippets.pi_agent = JSON.stringify(
      {
        providers: {
          "super-token-gateway": {
            baseUrl: `${base}/v1`,
            api: "openai-completions",
            apiKey: "GATEWAY_API_KEY",
            models: [{ id: modelName }],
          },
        },
      },
      null,
      2,
    );
  }
  if (operations.includes("responses")) {
    snippets.openai_responses_ts = `import OpenAI from "openai";\nconst client = new OpenAI({ baseURL: "${base}/v1", apiKey: process.env.GATEWAY_API_KEY });\nconst res = await client.responses.create({ model: "${modelName}", input: "Hello" });`;
  }
  if (operations.includes("messages")) {
    snippets.anthropic_curl = `curl ${base}${publicInferencePaths.messages} -H "${nativeApiKeyHeaders.messages}: $GATEWAY_API_KEY" -H "anthropic-version: 2023-06-01" -H "Content-Type: application/json" -d '${JSON.stringify({ model: modelName, max_tokens: 256, messages: [{ role: "user", content: "Hello" }] })}'`;
    snippets.anthropic_ts = `import Anthropic from "@anthropic-ai/sdk";\nconst client = new Anthropic({ baseURL: "${base}", apiKey: process.env.GATEWAY_API_KEY });\nconst res = await client.messages.create({ model: "${modelName}", max_tokens: 256, messages: [{ role: "user", content: "Hello" }] });`;
  }
  if (operations.includes("gemini")) {
    snippets.gemini_ts = `import { GoogleGenAI } from "@google/genai";\nconst ai = new GoogleGenAI({ apiKey: process.env.GATEWAY_API_KEY, httpOptions: { baseUrl: "${base}" } });\nconst res = await ai.models.generateContent({ model: "${modelName}", contents: "Hello" });`;
  }
  if (operations.includes("images")) {
    snippets.image_curl = `curl ${base}${publicInferencePaths.images} -H "Authorization: Bearer $GATEWAY_API_KEY" -H "Content-Type: application/json" -d '${JSON.stringify({ model: modelName, prompt: "A serene mountain landscape at sunrise" })}'`;
  }
  if (operations.includes("videos")) {
    snippets.video_curl = `curl ${base}${publicInferencePaths.videos} -H "Authorization: Bearer $GATEWAY_API_KEY" -H "Content-Type: application/json" -d '${JSON.stringify({ model: modelName, prompt: "A serene lake at sunrise", ratio: "16:9" })}'`;
  }
  if (operations.includes("speech")) {
    snippets.speech_curl = `curl ${base}${publicInferencePaths.speech} -H "Authorization: Bearer $GATEWAY_API_KEY" -H "Content-Type: application/json" -d '${JSON.stringify({ model: modelName, input: "Hello from Super Token Gateway" })}' --output speech.mp3`;
  }
  if (operations.includes("music")) {
    snippets.music_curl = `curl ${base}${publicInferencePaths.music} -H "Authorization: Bearer $GATEWAY_API_KEY" -H "Content-Type: application/json" -d '${JSON.stringify({ model: modelName, prompt: "Upbeat lo-fi synthwave instrumental" })}'`;
  }
  return snippets;
}
