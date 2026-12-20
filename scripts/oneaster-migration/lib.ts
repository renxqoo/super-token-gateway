import { createHash } from "node:crypto";
import type { ProviderAdapterOverrides } from "@gateway/ai";
import type { Dimension, Operation } from "@gateway/ai/values";
import { parseDecimalToAtoms, type Pricing, type RateCard, type Rational } from "@gateway/kernel";

const QUOTA_TO_POINTS_ATOMS_FACTOR = 100_000_000_000_000n;
const QUOTA_TO_USD_ATOMS_FACTOR = 1_000_000_000_000n;
const ONE_MILLION = 1_000_000n;
const EMAIL_PATTERN = /^[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
const LOCAL_PART_PATTERN = /^[A-Za-z0-9._+-]+$/;

export function deterministicUuid(key: string): string {
  const hex = createHash("sha256").update(`oneaster-migration:v1:${key}`).digest("hex");
  const variant = ((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16).padStart(2, "0");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(18, 20)}-${hex.slice(20, 32)}`;
}

export function quotaToPointsAtoms(quota: bigint | string | number): bigint {
  return BigInt(quota) * QUOTA_TO_POINTS_ATOMS_FACTOR;
}

export function quotaToUsdAtoms(quota: bigint | string | number): bigint {
  return BigInt(quota) * QUOTA_TO_USD_ATOMS_FACTOR;
}

function gcd(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x || 1n;
}

export function usdPerMillionToAtomRate(usdPerMillion: string): Rational {
  const atomsPerMillion = BigInt(parseDecimalToAtoms(usdPerMillion, { allowZero: true }));
  if (atomsPerMillion === 0n) {
    return { numerator: "0", denominator: "1" };
  }
  const divisor = gcd(atomsPerMillion, ONE_MILLION);
  return {
    numerator: (atomsPerMillion / divisor).toString(),
    denominator: (ONE_MILLION / divisor).toString(),
  };
}

function doubleRational(rate: Rational): Rational {
  const numerator = BigInt(rate.numerator) * 2n;
  const denominator = BigInt(rate.denominator);
  const divisor = gcd(numerator, denominator);
  return {
    numerator: (numerator / divisor).toString(),
    denominator: (denominator / divisor).toString(),
  };
}

function parseLinearTokenTerms(
  body: string,
  splitAnthropicCacheWriteTtl: boolean,
): Partial<Record<Dimension, Rational>> {
  const rates: Partial<Record<Dimension, Rational>> = {};
  const rawTerms = new Map<string, string>();
  for (const term of body.split("+")) {
    const match = /^(p|c|cr|cc|cc1h|cc12h|img_o)\s*\*\s*([0-9]+(?:\.[0-9]+)?)$/.exec(term.trim());
    if (!match || rawTerms.has(match[1]!)) throw new Error("Unsupported or duplicate billing term");
    rawTerms.set(match[1]!, match[2]!);
  }
  if (rawTerms.has("cc1h") && (!splitAnthropicCacheWriteTtl || !rawTerms.has("cc")))
    throw new Error("Incompatible cc1h term");
  if (rawTerms.has("cc12h")) {
    if (splitAnthropicCacheWriteTtl || !rawTerms.has("cc"))
      throw new Error("Incompatible cc12h term");
    rates.cache_write_12h_tokens = usdPerMillionToAtomRate(rawTerms.get("cc12h")!);
  }
  if (rawTerms.has("img_o"))
    rates.image_output_tokens = usdPerMillionToAtomRate(rawTerms.get("img_o")!);
  if (rawTerms.has("p")) rates.input_tokens = usdPerMillionToAtomRate(rawTerms.get("p")!);
  if (rawTerms.has("c")) rates.output_tokens = usdPerMillionToAtomRate(rawTerms.get("c")!);
  if (rawTerms.has("cr")) rates.cached_input_tokens = usdPerMillionToAtomRate(rawTerms.get("cr")!);
  if (rawTerms.has("cc")) {
    if (splitAnthropicCacheWriteTtl) {
      rates.cache_write_5m_tokens = usdPerMillionToAtomRate(rawTerms.get("cc")!);
      rates.cache_write_1h_tokens = rawTerms.has("cc1h")
        ? usdPerMillionToAtomRate(rawTerms.get("cc1h")!)
        : rates.input_tokens
          ? doubleRational(rates.input_tokens)
          : rates.cache_write_5m_tokens;
    } else {
      rates.cache_write_tokens = usdPerMillionToAtomRate(rawTerms.get("cc")!);
    }
  }
  return rates;
}

function buildTokenCeilings(
  rates: Partial<Record<Dimension, Rational>>,
  contextLength: number,
  maxOutputTokens: number,
): Record<string, string> {
  const ceilings: Record<string, string> = {};
  const ctx = String(contextLength);
  const out = String(maxOutputTokens);
  if (rates.input_tokens && rates.input_tokens.numerator !== "0") ceilings.input_tokens = ctx;
  if (rates.output_tokens && rates.output_tokens.numerator !== "0") ceilings.output_tokens = out;
  if (rates.cached_input_tokens && rates.cached_input_tokens.numerator !== "0") {
    ceilings.cached_input_tokens = ctx;
  }
  if (rates.cache_write_tokens && rates.cache_write_tokens.numerator !== "0") {
    ceilings.cache_write_tokens = ctx;
  }
  if (rates.cache_write_12h_tokens) ceilings.cache_write_12h_tokens = ctx;
  if (rates.image_output_tokens) ceilings.image_output_tokens = out;
  if (rates.cache_write_5m_tokens && rates.cache_write_5m_tokens.numerator !== "0") {
    ceilings.cache_write_5m_tokens = ctx;
  }
  if (rates.cache_write_1h_tokens && rates.cache_write_1h_tokens.numerator !== "0") {
    ceilings.cache_write_1h_tokens = ctx;
  }
  return ceilings;
}

export type ParsedPricingCard = {
  rates: Pricing["rates"];
  ceilings: Record<string, string>;
  pricing_spec: Pick<RateCard, "cliff" | "matrix" | "media_pricing"> | null;
};

function parseImageCountPricing(expr: string): ParsedPricingCard {
  const fixed = /^tier\("[^"]+",\s*fixed\(([0-9]+(?:\.[0-9]+)?)\)\)\s*\*\s*image_count$/.exec(expr);
  const rate = (usd: string) => ({ numerator: parseDecimalToAtoms(usd), denominator: "1" });
  const ceilings = { images: "128" };
  if (fixed) return { rates: { images: rate(fixed[1]!) }, ceilings, pricing_spec: null };
  function condition(tier: string, limit: number) {
    const side = (i: number) => `int(split(lower(param("size")),"x")[${i}])>${limit}`;
    return `(param("size")in["${tier}K","${tier}k"]||(param("size")!=nil&&param("size")matches"^[0-9]{1,6}[xX][0-9]{1,6}$"&&(${side(0)}||${side(1)})))`;
  }
  const prices: string[] = [];
  const normalized = expr
    .replace(/"[^"]*"|\s+/g, (token) => (token.startsWith('"') ? token : ""))
    .replace(/fixed\(([0-9]+(?:\.[0-9]+)?)\)/g, (_, price: string) => {
      prices.push(price);
      return "fixed()";
    });
  const expected = `(${condition("4", 3072)}?tier("4K",fixed()):(${condition("2", 1536)}?tier("2K",fixed()):tier("1K",fixed())))*image_count`;
  if (normalized !== expected || prices.length !== 3)
    throw new Error("Unsupported image_count billing expression");
  return {
    rates: { images: rate(prices[2]!) },
    ceilings,
    pricing_spec: {
      matrix: [
        { match: { image_size_tier: "2K" }, rates: { images: rate(prices[1]!) } },
        { match: { image_size_tier: "4K" }, rates: { images: rate(prices[0]!) } },
      ],
    },
  };
}

export function parseOneAsterBillingExpr(
  expr: string,
  contextLength: number,
  maxOutputTokens: number,
  options?: { splitAnthropicCacheWriteTtl?: boolean },
): ParsedPricingCard {
  const splitAnthropicCacheWriteTtl = options?.splitAnthropicCacheWriteTtl === true;
  const trimmed = expr.trim();
  if (trimmed.endsWith("image_count")) return parseImageCountPricing(trimmed);
  const cliffMatch =
    /^len\s*<=\s*(\d+)\s*\?\s*tier\("[^"]+",\s*([^)]+)\)\s*:\s*tier\("[^"]+",\s*([^)]+)\)$/.exec(
      trimmed,
    );
  if (cliffMatch) {
    const threshold = BigInt(cliffMatch[1]!);
    const lowRates = parseLinearTokenTerms(cliffMatch[2]!, splitAnthropicCacheWriteTtl);
    const highRates = parseLinearTokenTerms(cliffMatch[3]!, splitAnthropicCacheWriteTtl);
    if (
      !lowRates.input_tokens ||
      !lowRates.output_tokens ||
      !highRates.input_tokens ||
      !highRates.output_tokens ||
      Object.keys(lowRates).sort().join() !== Object.keys(highRates).sort().join() ||
      lowRates.image_output_tokens
    ) {
      throw new Error(`Incompatible cliff tiers in billing_expr: ${expr}`);
    }
    const driver: Dimension[] = ["input_tokens", "cached_input_tokens"];
    if (lowRates.cache_write_tokens || highRates.cache_write_tokens) {
      driver.push("cache_write_tokens");
    }
    if (lowRates.cache_write_5m_tokens || highRates.cache_write_5m_tokens) {
      driver.push("cache_write_5m_tokens");
    }
    if (lowRates.cache_write_1h_tokens || highRates.cache_write_1h_tokens) {
      driver.push("cache_write_1h_tokens");
    }
    const ceilings = buildTokenCeilings(
      { ...lowRates, ...highRates },
      contextLength,
      maxOutputTokens,
    );
    return {
      rates: lowRates,
      ceilings,
      pricing_spec: {
        cliff: {
          driver,
          tiers: [
            { min_driver: "0", rates: lowRates },
            { min_driver: (threshold + 1n).toString(), rates: highRates },
          ],
        },
      },
    };
  }
  const flatMatch = /^tier\("[^"]+",\s*([^)]+)\)$/.exec(trimmed);
  if (!flatMatch) {
    throw new Error(`Unsupported text billing_expr format: ${expr}`);
  }
  const rates = parseLinearTokenTerms(flatMatch[1]!, splitAnthropicCacheWriteTtl);
  if (!rates.input_tokens || !rates.output_tokens) {
    throw new Error(`Missing token rates in billing_expr: ${expr}`);
  }
  return {
    rates,
    ceilings: buildTokenCeilings(rates, contextLength, maxOutputTokens),
    pricing_spec: rates.image_output_tokens ? { media_pricing: "partitioned" } : null,
  };
}

export function clampNonNegativeQuota(raw: string | bigint | number | null | undefined): bigint {
  if (raw === null || raw === undefined) return 0n;
  const value = typeof raw === "bigint" ? raw : BigInt(raw);
  return value > 0n ? value : 0n;
}

export function allocateMigratedUserIdentities<
  T extends { id: number; username: string; status: number; deleted_at: Date | null },
>(users: readonly T[]): Map<number, { email: string; username: string | null }> {
  const ordered = [...users].sort((a, b) => {
    const rank = (u: T) => (u.deleted_at ? 2 : u.status === 1 ? 0 : 1);
    const diff = rank(a) - rank(b);
    return diff !== 0 ? diff : a.id - b.id;
  });
  const usedEmails = new Set<string>();
  const usedLowerUsernames = new Set<string>();
  const allocated = new Map<number, { email: string; username: string | null }>();
  for (const u of ordered) {
    let email = sanitizeMigrationEmail(u.username, u.id);
    if (usedEmails.has(email)) {
      email = `user-${u.id}@jyzstoken.com`;
    }
    usedEmails.add(email);
    let username: string | null = null;
    if (!u.deleted_at) {
      const trimmed = u.username.trim();
      if (trimmed.length > 0 && !usedLowerUsernames.has(trimmed.toLowerCase())) {
        username = trimmed;
        usedLowerUsernames.add(trimmed.toLowerCase());
      }
    }
    allocated.set(u.id, { email, username });
  }
  return allocated;
}

export function isSupportedPasswordHash(hash: string | null | undefined): boolean {
  if (!hash) return false;
  return (
    hash.startsWith("$argon2") ||
    hash.startsWith("$2a$") ||
    hash.startsWith("$2b$") ||
    hash.startsWith("$2y$")
  );
}

export function resolveMigratedPasswordHash(
  sourcePassword: string | null | undefined,
  existingHash: string | null | undefined,
  lockedHash: string,
): string {
  if (isSupportedPasswordHash(sourcePassword)) return sourcePassword!;
  if (isSupportedPasswordHash(existingHash)) return existingHash!;
  return lockedHash;
}

export function sanitizeMigrationEmail(
  username: string,
  userId: number,
  domain = "jyzstoken.com",
): string {
  const trimmed = username.trim();
  if (EMAIL_PATTERN.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  if (LOCAL_PART_PATTERN.test(trimmed)) {
    return `${trimmed.toLowerCase()}@${domain}`;
  }
  return `user-${userId}@${domain}`;
}

export function parseChannelModels(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(",")) {
    const name = part.trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push(name);
  }
  return out;
}

export function parseChannelModelMapping(raw: string | null | undefined): Record<string, string> {
  if (!raw || !raw.trim()) return {};
  const parsed = JSON.parse(raw) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(parsed)) {
    if (typeof v === "string" && v.trim()) out[k.trim()] = v.trim();
  }
  return out;
}

export function parseTeamKeyModels(raw: string | null | undefined): string[] {
  if (!raw || !raw.trim()) return [];
  const trimmed = raw.trim();
  if (trimmed === "*") return [];
  if (trimmed.startsWith("[")) {
    const parsed = JSON.parse(trimmed) as unknown;
    if (!Array.isArray(parsed)) return [];
    return [
      ...new Set(parsed.filter((v): v is string => typeof v === "string" && v.trim().length > 0)),
    ];
  }
  return parseChannelModels(trimmed);
}

export type OneAsterChannelInput = {
  id: number;
  type: number;
  status: number;
  name: string;
  base_url: string;
  models: string;
  settings: string | null;
};

export type ClassifiedChannel = {
  upstreamAccountSlug: "kie" | "tianshu" | "mi-oneaster";
  providerName:
    | "kie-claude"
    | "kie-responses"
    | "kie-openai"
    | "new-api-anthropic"
    | "new-api-openai"
    | "new-api-gemini";
  baseUrl: string;
  active: boolean;
  phase2Media: boolean;
  adapterConfig: ProviderAdapterOverrides;
};

export function classifyOneAsterChannel(channel: OneAsterChannelInput): ClassifiedChannel {
  const baseUrl = channel.base_url.trim().replace(/\/+$/, "");
  const host = new URL(baseUrl).hostname.toLowerCase();
  const upstreamAccountSlug = host.includes("tianshuapi.com")
    ? "tianshu"
    : host.includes("mi.oneaster.ai")
      ? "mi-oneaster"
      : "kie";
  const adapterConfig: ProviderAdapterOverrides =
    upstreamAccountSlug === "mi-oneaster" && channel.name.toLowerCase().includes("gpt-6.3")
      ? {
          request_transforms: [
            { op: "delete_if_equals", path: "reasoning_effort", value: "none" },
            { op: "delete_if_equals", path: "reasoning.effort", value: "none" },
          ],
        }
      : {};

  if (channel.type === 61) {
    return {
      upstreamAccountSlug,
      providerName: "kie-openai",
      baseUrl,
      active: false,
      phase2Media: true,
      adapterConfig: {},
    };
  }

  const enabled = channel.status === 1;
  const models = parseChannelModels(channel.models);
  const allClaude = models.length > 0 && models.every((m) => m.startsWith("claude-"));
  const allGemini = models.length > 0 && models.every((m) => m.startsWith("gemini-"));
  const allImage =
    models.length > 0 && models.every((m) => m.includes("nano-banana") || m.includes("image"));

  if (channel.type === 14) {
    return {
      upstreamAccountSlug,
      providerName: upstreamAccountSlug === "kie" ? "kie-claude" : "new-api-anthropic",
      baseUrl,
      active: enabled,
      phase2Media: false,
      adapterConfig,
    };
  }

  if (channel.type === 58) {
    let suffix = "";
    if (channel.settings) {
      const parsed = JSON.parse(channel.settings) as {
        advanced_custom?: { advanced_routes?: Array<{ upstream_path?: string }> };
      };
      const upstreamPath = parsed.advanced_custom?.advanced_routes?.[0]?.upstream_path ?? "";
      const match = /^(\/[a-zA-Z0-9_-]+)\/v1\/responses$/.exec(upstreamPath);
      if (match) suffix = match[1]!;
    }
    return {
      upstreamAccountSlug,
      providerName: "kie-responses",
      baseUrl: `${baseUrl}${suffix}`,
      active: enabled,
      phase2Media: false,
      adapterConfig,
    };
  }

  if (channel.type === 24) {
    return {
      upstreamAccountSlug,
      providerName: "new-api-gemini",
      baseUrl,
      active: enabled,
      phase2Media: false,
      adapterConfig,
    };
  }

  if (channel.type === 1) {
    if (baseUrl.endsWith("/codex")) {
      return {
        upstreamAccountSlug,
        providerName: "kie-responses",
        baseUrl,
        active: enabled,
        phase2Media: false,
        adapterConfig,
      };
    }
    return {
      upstreamAccountSlug,
      providerName: upstreamAccountSlug === "kie" ? "kie-openai" : "new-api-openai",
      baseUrl,
      active: enabled,
      phase2Media: false,
      adapterConfig,
    };
  }

  if (channel.type === 60) {
    if (allImage) {
      return {
        upstreamAccountSlug,
        providerName: "new-api-gemini",
        baseUrl,
        active: false,
        phase2Media: true,
        adapterConfig: {},
      };
    }
    if (allClaude) {
      return {
        upstreamAccountSlug,
        providerName: "new-api-anthropic",
        baseUrl,
        active: enabled,
        phase2Media: false,
        adapterConfig,
      };
    }
    if (allGemini) {
      return {
        upstreamAccountSlug,
        providerName: "new-api-gemini",
        baseUrl,
        active: enabled,
        phase2Media: false,
        adapterConfig,
      };
    }
    return {
      upstreamAccountSlug,
      providerName: "new-api-openai",
      baseUrl,
      active: enabled,
      phase2Media: false,
      adapterConfig,
    };
  }

  return {
    upstreamAccountSlug,
    providerName: upstreamAccountSlug === "kie" ? "kie-openai" : "new-api-openai",
    baseUrl,
    active: enabled,
    phase2Media: false,
    adapterConfig,
  };
}

export function inferOperationFromPathOrModel(path: string | null, model: string): Operation {
  const normalizedPath = (path ?? "").toLowerCase();
  if (normalizedPath.includes("/v1/messages")) return "messages";
  if (normalizedPath.includes("/v1/responses")) return "responses";
  if (normalizedPath.includes("/v1beta/models")) return "gemini";
  if (normalizedPath.includes("/v1/images")) return "images";
  if (normalizedPath.includes("/v1/videos")) return "videos";
  if (normalizedPath.includes("/v1/chat/completions")) return "chat";
  const lower = model.toLowerCase();
  if (lower.startsWith("claude-")) return "messages";
  if (lower.startsWith("gemini-")) return "gemini";
  if (lower.includes("gpt-6") || lower.includes("gpt-5")) return "responses";
  return "chat";
}

export function inferProviderBrand(modelName: string): string {
  const lower = modelName.toLowerCase();
  if (lower.startsWith("claude-")) return "anthropic";
  if (lower.startsWith("gpt-")) return "openai";
  if (lower.startsWith("gemini-") || lower.startsWith("veo-") || lower.startsWith("nano-banana")) {
    return "google";
  }
  if (lower.startsWith("grok-")) return "xai";
  if (lower.startsWith("kimi-")) return "moonshot";
  if (lower.startsWith("minimax-") || lower.startsWith("speech-") || lower.startsWith("music-")) {
    return "minimax";
  }
  if (lower.startsWith("kling-")) return "kling";
  if (lower.startsWith("seedance-") || lower.startsWith("seedream-")) return "bytedance";
  if (lower.startsWith("wan-")) return "alibaba";
  return "gateway";
}

export function modelContextSpec(modelName: string): {
  contextLength: number;
  maxOutputTokens: number;
} {
  const lower = modelName.toLowerCase();
  if (
    lower.startsWith("claude-opus-5") ||
    lower.startsWith("claude-sonnet-5") ||
    lower.startsWith("claude-haiku-5")
  ) {
    return { contextLength: 1_000_000, maxOutputTokens: 64_000 };
  }
  if (lower.startsWith("claude-")) {
    return { contextLength: 200_000, maxOutputTokens: 64_000 };
  }
  if (lower.startsWith("gemini-")) {
    return { contextLength: 1_000_000, maxOutputTokens: 65_536 };
  }
  if (lower.startsWith("gpt-6") || lower.startsWith("gpt-5.6")) {
    return { contextLength: 1_000_000, maxOutputTokens: 128_000 };
  }
  if (lower.startsWith("gpt-")) {
    return { contextLength: 400_000, maxOutputTokens: 128_000 };
  }
  if (lower.startsWith("grok-") || lower.startsWith("kimi-")) {
    return { contextLength: 256_000, maxOutputTokens: 65_536 };
  }
  return { contextLength: 200_000, maxOutputTokens: 32_768 };
}
