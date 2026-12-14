import { expect, test } from "bun:test";
import {
  allocateMigratedUserIdentities,
  clampNonNegativeQuota,
  classifyOneAsterChannel,
  deterministicUuid,
  parseOneAsterTextBillingExpr,
  parseTeamKeyModels,
  quotaToPointsAtoms,
  quotaToUsdAtoms,
  resolveMigratedPasswordHash,
  sanitizeMigrationEmail,
  usdPerMillionToAtomRate,
} from "../lib.ts";
import { parseDurationMs, validClientIp } from "../history.ts";

test("quota conversion matches exact 1 USD = 100 POINTS = 1,000,000 quota scale", () => {
  expect(quotaToUsdAtoms(1_000_000n)).toBe(1_000_000_000_000_000_000n);
  expect(quotaToPointsAtoms(1_000_000n)).toBe(100_000_000_000_000_000_000n);
  expect(quotaToPointsAtoms(100_000_000n)).toBe(10_000_000_000_000_000_000_000n);
  expect(usdPerMillionToAtomRate("2.88")).toEqual({
    numerator: "2880000000000",
    denominator: "1",
  });
  expect(usdPerMillionToAtomRate("0.0072")).toEqual({
    numerator: "7200000000",
    denominator: "1",
  });
});

test("billing_expr parser handles flat and cliff tiered expressions with required ceilings", () => {
  const flat = parseOneAsterTextBillingExpr(
    'tier("base", p * 2.88 + c * 14.4 + cr * 0.144 + cc * 3.6)',
    200_000,
    64_000,
  );
  expect(flat.pricing_spec).toBeNull();
  expect(flat.rates.input_tokens).toEqual({ numerator: "2880000000000", denominator: "1" });
  expect(flat.rates.output_tokens).toEqual({ numerator: "14400000000000", denominator: "1" });
  expect(flat.rates.cached_input_tokens).toEqual({ numerator: "144000000000", denominator: "1" });
  expect(flat.rates.cache_write_tokens).toEqual({ numerator: "3600000000000", denominator: "1" });
  expect(flat.ceilings).toEqual({
    input_tokens: "200000",
    output_tokens: "64000",
    cached_input_tokens: "200000",
    cache_write_tokens: "200000",
  });

  const cliff = parseOneAsterTextBillingExpr(
    'len <= 272000 ? tier("base", p * 1.2 + c * 6 + cr * 0.06 + cc * 1.5) : tier("context_over_272000", p * 2.4 + c * 9 + cr * 0.12 + cc * 3)',
    400_000,
    128_000,
  );
  expect(cliff.pricing_spec?.cliff?.driver).toEqual([
    "input_tokens",
    "cached_input_tokens",
    "cache_write_tokens",
  ]);
  expect(cliff.pricing_spec?.cliff?.tiers).toHaveLength(2);
  expect(cliff.pricing_spec?.cliff?.tiers[0]?.min_driver).toBe("0");
  expect(cliff.pricing_spec?.cliff?.tiers[1]?.min_driver).toBe("272001");
  expect(cliff.pricing_spec?.cliff?.tiers[1]?.rates.output_tokens).toEqual({
    numerator: "9000000000000",
    denominator: "1",
  });
});

test("email sanitization preserves valid emails, normalizes ASCII usernames, and falls back on non-ASCII", () => {
  expect(sanitizeMigrationEmail("Alice@Example.COM", 5)).toBe("alice@example.com");
  expect(sanitizeMigrationEmail("Team_Lead-1", 12)).toBe("team_lead-1@jyzstoken.com");
  expect(sanitizeMigrationEmail("测试用户", 77)).toBe("user-77@jyzstoken.com");
});

test("channel classifier maps all OneAster channel types to exact STG provider adapters and URLs", () => {
  expect(
    classifyOneAsterChannel({
      id: 6,
      type: 58,
      status: 1,
      name: "KIE GPT Responses",
      base_url: "https://api.kie.ai",
      models: "gpt-6-astra",
      settings: JSON.stringify({
        advanced_custom: {
          advanced_routes: [
            {
              incoming_path: "/v1/responses",
              upstream_path: "/codex/v1/responses",
            },
          ],
        },
      }),
    }),
  ).toEqual({
    upstreamAccountSlug: "kie",
    providerName: "kie-responses",
    baseUrl: "https://api.kie.ai/codex",
    active: true,
    phase2Media: false,
    adapterConfig: {},
  });

  expect(
    classifyOneAsterChannel({
      id: 5,
      type: 14,
      status: 1,
      name: "KIE Claude",
      base_url: "https://api.kie.ai/claude",
      models: "claude-haiku-5-5,claude-opus-5-5",
      settings: null,
    }),
  ).toEqual({
    upstreamAccountSlug: "kie",
    providerName: "kie-claude",
    baseUrl: "https://api.kie.ai/claude",
    active: true,
    phase2Media: false,
    adapterConfig: {},
  });

  expect(
    classifyOneAsterChannel({
      id: 9,
      type: 1,
      status: 1,
      name: "KIE Gemini Carbon",
      base_url: "https://api.kie.ai/gemini-4-carbon-openai",
      models: "gemini-4-carbon",
      settings: null,
    }),
  ).toEqual({
    upstreamAccountSlug: "kie",
    providerName: "kie-openai",
    baseUrl: "https://api.kie.ai/gemini-4-carbon-openai",
    active: true,
    phase2Media: false,
    adapterConfig: {},
  });

  expect(
    classifyOneAsterChannel({
      id: 16,
      type: 60,
      status: 1,
      name: "tianshu-claude-ccmax",
      base_url: "https://ai.tianshuapi.com",
      models: "claude-sonnet-5-5,claude-opus-5-5",
      settings: null,
    }),
  ).toEqual({
    upstreamAccountSlug: "tianshu",
    providerName: "new-api-anthropic",
    baseUrl: "https://ai.tianshuapi.com",
    active: true,
    phase2Media: false,
    adapterConfig: {},
  });

  expect(
    classifyOneAsterChannel({
      id: 23,
      type: 60,
      status: 1,
      name: "mi-oneaster-claude",
      base_url: "https://mi.oneaster.ai",
      models: "claude-sonnet-5-5,claude-haiku-5-5",
      settings: null,
    }),
  ).toEqual({
    upstreamAccountSlug: "mi-oneaster",
    providerName: "new-api-anthropic",
    baseUrl: "https://mi.oneaster.ai",
    active: true,
    phase2Media: false,
    adapterConfig: {},
  });

  expect(
    classifyOneAsterChannel({
      id: 22,
      type: 1,
      status: 1,
      name: "mi-oneaster-gpt",
      base_url: "https://mi.oneaster.ai",
      models: "gpt-6.1-sol,gpt-6-sol",
      settings: null,
    }),
  ).toEqual({
    upstreamAccountSlug: "mi-oneaster",
    providerName: "new-api-openai",
    baseUrl: "https://mi.oneaster.ai",
    active: true,
    phase2Media: false,
    adapterConfig: {},
  });

  expect(
    classifyOneAsterChannel({
      id: 24,
      type: 24,
      status: 1,
      name: "mi-oneaster-gemini",
      base_url: "https://mi.oneaster.ai",
      models: "gemini-4-hydrogen,gemini-3.8-flash",
      settings: null,
    }),
  ).toEqual({
    upstreamAccountSlug: "mi-oneaster",
    providerName: "new-api-gemini",
    baseUrl: "https://mi.oneaster.ai",
    active: true,
    phase2Media: false,
    adapterConfig: {},
  });

  expect(
    classifyOneAsterChannel({
      id: 13,
      type: 61,
      status: 1,
      name: "KIE Image Models",
      base_url: "https://api.kie.ai",
      models: "nano-banana-pro",
      settings: null,
    }).phase2Media,
  ).toBe(true);
});

test("deterministicUuid and parseTeamKeyModels produce stable outputs", () => {
  const id = deterministicUuid("team:1");
  expect(id).toBe(deterministicUuid("team:1"));
  expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(parseTeamKeyModels("[]")).toEqual([]);
  expect(parseTeamKeyModels('["claude-opus-5-5","gpt-6.2-sol"]')).toEqual([
    "claude-opus-5-5",
    "gpt-6.2-sol",
  ]);
});

test("symptom: soft-deleted user collisions, !locked/bcrypt passwords, negative quotas, invalid IPs, and duration bounds are handled safely", () => {
  const identities = allocateMigratedUserIdentities([
    { id: 1, username: "alice", status: 1, deleted_at: new Date("2026-01-01T00:00:00Z") },
    { id: 2, username: "Alice", status: 1, deleted_at: null },
    { id: 3, username: "alice@jyzstoken.com", status: 1, deleted_at: null },
  ]);
  expect(identities.get(2)).toEqual({ email: "alice@jyzstoken.com", username: "Alice" });
  expect(identities.get(3)).toEqual({
    email: "user-3@jyzstoken.com",
    username: "alice@jyzstoken.com",
  });
  expect(identities.get(1)).toEqual({ email: "user-1@jyzstoken.com", username: null });

  const locked = "$argon2id$v=19$m=65536,t=2,p=1$fake$hash";
  expect(resolveMigratedPasswordHash("$argon2id$src", "!locked", locked)).toBe("$argon2id$src");
  expect(resolveMigratedPasswordHash("$2b$10$bcryptsrc", "!locked", locked)).toBe(
    "$2b$10$bcryptsrc",
  );
  expect(resolveMigratedPasswordHash("!disabled", "$argon2id$existing", locked)).toBe(
    "$argon2id$existing",
  );
  expect(resolveMigratedPasswordHash("!disabled", "!locked", locked)).toBe(locked);
  expect(resolveMigratedPasswordHash("", null, locked)).toBe(locked);

  expect(clampNonNegativeQuota("-500")).toBe(0n);
  expect(clampNonNegativeQuota("0")).toBe(0n);
  expect(clampNonNegativeQuota("12345")).toBe(12_345n);

  expect(validClientIp("127.0.0.1")).toBe("127.0.0.1");
  expect(validClientIp("2001:db8::1")).toBe("2001:db8::1");
  expect(validClientIp("999.999.999.999")).toBeNull();
  expect(validClientIp(":::")).toBeNull();
  expect(validClientIp("")).toBeNull();

  expect(parseDurationMs("1.234")).toBe(1234);
  expect(parseDurationMs("not-a-number")).toBe(0);
  expect(parseDurationMs("-5")).toBe(0);
  expect(parseDurationMs("999999999")).toBe(2_147_483_647);
});
