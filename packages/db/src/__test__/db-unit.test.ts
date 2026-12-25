import { describe, expect, test } from "bun:test";
import type { SQL } from "bun";
import { getTableColumns, getTableName } from "drizzle-orm";
import {
  DB_POOL_PROFILES,
  MIGRATION_MANIFEST,
  NIL_UUID,
  SCHEMA_VERSION,
  asyncTasks,
  computePriceVersionDigest,
  computePricingTablesDigest,
  createDbPool,
  fastUuidV7,
  loadCompiledPricingPlan,
  loadCurrencyDecimalsMap,
  platformSettings,
  priceVersions,
  queryNextPricingTransitionDelayMs,
  queryPricingRules,
  userTables,
  verifyMigrationChecksums,
  type LoadedPricingTables,
} from "../index.ts";

const EXPECTED_USER_TABLES = [
  "admin_audit_logs",
  "alert_deliveries",
  "alert_rules",
  "api_key_spend_buckets",
  "api_keys",
  "async_tasks",
  "channel_health_events",
  "channel_runtime_overrides",
  "channel_keys",
  "channels",
  "currencies",
  "enterprise_applications",
  "enterprise_member_allocations",
  "fx_rate_versions",
  "inference_request_logs",
  "invoices",
  "mail_jobs",
  "model_routes",
  "models",
  "oauth_accounts",
  "org_billing_profiles",
  "org_invitations",
  "org_members",
  "org_pricing_overrides",
  "org_routing_preferences",
  "organizations",
  "payment_orders",
  "payment_refunds",
  "plans",
  "platform_settings",
  "price_versions",
  "pricing_modifiers",
  "pricing_snapshots",
  "rate_limit_overrides",
  "redeem_code_claims",
  "redeem_codes",
  "referral_rewards",
  "sessions",
  "subscriptions",
  "usage_charges",
  "usage_charges_archived_months",
  "usage_daily_rollups",
  "usage_monitor_findings",
  "users",
  "wallet_grants",
  "wallet_transactions",
  "wallets",
].sort();

function extractSqlColumns(combinedSql: string, tableName: string): string[] {
  const blockMatch = new RegExp(
    `CREATE TABLE public\\.${tableName}\\s*\\(([\\s\\S]*?)\\n\\)(?:\\s*PARTITION BY[^;]*)?;`,
  ).exec(combinedSql);
  expect(blockMatch, `Missing SQL CREATE TABLE for ${tableName}`).not.toBeNull();
  const cols = new Set<string>();
  const bodyLines = blockMatch![1]!
    .split("\n")
    .filter((line) => /^ {2}[a-z][a-z0-9_]*\s+[A-Z]/.test(line))
    .map((line) => line.trim())
    .filter(
      (line) =>
        !line.startsWith("CONSTRAINT ") &&
        !line.startsWith("PRIMARY KEY") &&
        !line.startsWith("UNIQUE ") &&
        !line.startsWith("CHECK "),
    );
  for (const line of bodyLines) {
    cols.add(line.split(/\s+/)[0]!);
  }
  const alterRegex = new RegExp(`ALTER TABLE public\\.${tableName}\\b([\\s\\S]*?);`, "g");
  for (const match of combinedSql.matchAll(alterRegex)) {
    for (const addMatch of match[1]!.matchAll(
      /ADD COLUMN\s+(?:IF NOT EXISTS\s+)?([a-z][a-z0-9_]*)\b/g,
    )) {
      cols.add(addMatch[1]!);
    }
  }
  return [...cols].sort();
}

describe("fastUuidV7 and NIL_UUID", () => {
  test("NIL_UUID is the canonical all-zero UUID", () => {
    expect(NIL_UUID).toBe("00000000-0000-0000-0000-000000000000");
  });

  test("generates strictly monotonic RFC 9562 UUIDv7 identifiers with valid version and variant bits", () => {
    const pattern = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    const beforeMs = Date.now();
    const count = 10_000;
    const generated: string[] = [];
    for (let i = 0; i < count; i++) {
      generated.push(fastUuidV7());
    }
    const afterMs = Date.now();

    const unique = new Set(generated);
    expect(unique.size).toBe(count);

    for (let i = 0; i < generated.length; i++) {
      const current = generated[i]!;
      expect(current).toMatch(pattern);
      if (i > 0) {
        expect(generated[i - 1]! < current).toBe(true);
      }
    }

    const firstTsHex = `${generated[0]!.slice(0, 8)}${generated[0]!.slice(9, 13)}`;
    const firstTsMs = Number.parseInt(firstTsHex, 16);
    expect(firstTsMs).toBeGreaterThanOrEqual(beforeMs);
    expect(firstTsMs).toBeLessThanOrEqual(afterMs + 50);
  });
});

describe("migration manifest and checksum verification", () => {
  test("contains 0001 through 0011 migrations matching SCHEMA_VERSION and verified SHA-256", async () => {
    expect(SCHEMA_VERSION).toBe(2026122502);
    expect(MIGRATION_MANIFEST.migrations).toHaveLength(11);
    expect(MIGRATION_MANIFEST.migrations[0]?.version).toBe(2026122110);
    expect(MIGRATION_MANIFEST.migrations[1]?.version).toBe(2026122201);
    expect(MIGRATION_MANIFEST.migrations[2]?.version).toBe(2026122301);
    expect(MIGRATION_MANIFEST.migrations[3]?.version).toBe(2026122302);
    expect(MIGRATION_MANIFEST.migrations[4]?.version).toBe(2026122303);
    expect(MIGRATION_MANIFEST.migrations[5]?.version).toBe(2026122304);
    expect(MIGRATION_MANIFEST.migrations[6]?.version).toBe(2026122305);
    expect(MIGRATION_MANIFEST.migrations[7]?.version).toBe(2026122401);
    expect(MIGRATION_MANIFEST.migrations[8]?.version).toBe(2026122402);
    expect(MIGRATION_MANIFEST.migrations[9]?.version).toBe(2026122501);
    expect(MIGRATION_MANIFEST.migrations[10]?.version).toBe(2026122502);

    const verified = await verifyMigrationChecksums();
    expect(verified).toHaveLength(11);
    const paths: string[] = [];
    for (const entry of verified) {
      expect(entry.files).toHaveLength(1);
      const file = entry.files[0]!;
      paths.push(file.path);
      const recomputed = new Bun.CryptoHasher("sha256").update(file.source).digest("hex");
      expect(recomputed).toBe(file.checksum);
    }
    expect(paths).toEqual([
      "./migrations/0001_v6_baseline.sql",
      "./migrations/0002_v6_business_parity.sql",
      "./migrations/0003_v6_api_key_revocation.sql",
      "./migrations/0004_v6_perf_10x.sql",
      "./migrations/0005_v6_brin_and_autovacuum.sql",
      "./migrations/0006_v6_risk_control.sql",
      "./migrations/0007_v6_customer_domain_and_enterprise_onboarding.sql",
      "./migrations/0008_v6_field_trial_hardening.sql",
      "./migrations/0009_v6_price_version_lifecycle.sql",
      "./migrations/0010_v6_deep_review_hardening.sql",
      "./migrations/0011_v6_integrity_and_pricing_hardening.sql",
    ]);

    const sqlFiles = await Array.fromAsync(
      new Bun.Glob("*.sql").scan(new URL("../migrations", import.meta.url).pathname),
    );
    expect(sqlFiles.map((file) => `./migrations/${file}`).sort()).toEqual(paths.sort());
  });

  test("rejects unknown target migration version", async () => {
    await expect(verifyMigrationChecksums(1999010101)).rejects.toThrow(
      "Unknown database migration version",
    );
  });
});

describe("47-table Drizzle schema parity and explicit exports", () => {
  test("exports exact 47 user tables matching 0001 through 0007 SQL tables and columns", async () => {
    const drizzleTables = Object.values(userTables);
    expect(drizzleTables).toHaveLength(47);

    const drizzleNames: string[] = drizzleTables.map((table) => getTableName(table)).sort();
    expect(drizzleNames).toEqual(EXPECTED_USER_TABLES);

    const verified = await verifyMigrationChecksums();
    const combinedSql = verified
      .flatMap((entry) => entry.files.map((file) => file.source))
      .join("\n");
    const droppedTables = new Set(
      [...combinedSql.matchAll(/DROP TABLE (?:IF EXISTS )?public\.(\w+)\s*;/g)].map(
        (match) => match[1]!,
      ),
    );
    const sqlTables = [
      ...combinedSql.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?public\.(\w+)\s*\(/g),
    ]
      .map((match) => match[1]!)
      .filter((name) => !droppedTables.has(name))
      .sort();
    expect(sqlTables).toEqual([...EXPECTED_USER_TABLES, "schema_migrations"].sort());

    for (const table of drizzleTables) {
      const tableName = getTableName(table);
      const sqlColumns = extractSqlColumns(combinedSql, tableName);
      const drizzleColumns = Object.values(getTableColumns(table))
        .map((column) => column.name)
        .sort();
      expect(drizzleColumns, `Column parity mismatch on ${tableName}`).toEqual(sqlColumns);
    }
    expect(getTableColumns(priceVersions).isDedicated.name).toBe("is_dedicated");
    expect(getTableColumns(asyncTasks).requestPricingContext.name).toBe("request_pricing_context");
  });

  test("pgJsonb preserves string JSONB literals without double-parsing", () => {
    const col = getTableColumns(platformSettings).value;
    expect(col.mapFromDriverValue("0")).toBe("0");
    expect(col.mapFromDriverValue("123")).toBe("123");
    expect(col.mapFromDriverValue("true")).toBe("true");
    expect(col.mapFromDriverValue('{"nested":true}')).toBe('{"nested":true}');
    expect(col.mapFromDriverValue({ ok: true })).toEqual({ ok: true });
    expect(col.mapFromDriverValue([1, 2])).toEqual([1, 2]);
  });

  test("index entry points use explicit exports without export *", async () => {
    for (const rel of ["../index.ts", "../schema/index.ts", "../partitions.ts"]) {
      const source = await Bun.file(new URL(rel, import.meta.url)).text();
      expect(source).not.toMatch(/\bexport\s*\*/);
    }
  });
});

function createMockSql(handler: (sqlText: string, values: readonly unknown[]) => unknown): {
  db: SQL;
  queries: { sql: string; values: readonly unknown[] }[];
} {
  const queries: { sql: string; values: readonly unknown[] }[] = [];
  const fn = (strings: TemplateStringsArray, ...values: unknown[]) => {
    const sqlText = strings.join("?");
    queries.push({ sql: sqlText, values });
    return Promise.resolve(handler(sqlText, values));
  };
  return { db: fn as unknown as SQL, queries };
}

describe("pricing-store queries, compilation, and canonical digests", () => {
  test("loadCurrencyDecimalsMap merges defaults with valid database rows", async () => {
    const { db } = createMockSql(() => [
      { code: "USD", decimals: 9 },
      { code: "JPY", decimals: 0 },
      { code: "POINTS", decimals: 6 },
    ]);
    const map = await loadCurrencyDecimalsMap(db);
    expect(map.USD).toBe(9);
    expect(map.JPY).toBe(0);
    expect(map.POINTS).toBe(6);
  });

  test("queryPricingRules filters is_dedicated inside DISTINCT ON and preserves zero-resurrection outer effective_to check", async () => {
    const mockNow = createMockSql(() => []);
    await queryPricingRules(mockNow.db);
    expect(mockNow.queries).toHaveLength(4);
    const activeNowSql = mockNow.queries[0]!.sql;
    expect(activeNowSql).toContain("AND is_dedicated = false");
    expect(activeNowSql).not.toContain("NOT IN");
    expect(activeNowSql).toContain("AND effective_from <= now()");
    expect(activeNowSql).toContain(
      "WHERE latest.effective_to IS NULL OR latest.effective_to > now()",
    );
    expect(mockNow.queries[2]!.sql).toContain("SELECT id, name, layer");

    const cutoff = "2026-06-15T00:00:00.000Z";
    const mockCutoff = createMockSql(() => []);
    await queryPricingRules(mockCutoff.db, cutoff);
    expect(mockCutoff.queries[0]!.sql).toContain("AND is_dedicated = false");
    expect(mockCutoff.queries[0]!.sql).toContain("effective_from <= ?::timestamptz");
    expect(mockCutoff.queries[0]!.sql).toContain(
      "WHERE latest.effective_to IS NULL OR latest.effective_to > ?::timestamptz",
    );
    expect(mockCutoff.queries[0]!.values).toEqual([cutoff, cutoff]);
    expect(mockCutoff.queries[1]!.values).toEqual([cutoff, cutoff]);
  });

  test("queryNextPricingTransitionDelayMs parses positive integer delays and ignores empty results", async () => {
    const positive = createMockSql(() => [{ delay_ms: "4250" }]);
    expect(await queryNextPricingTransitionDelayMs(positive.db)).toBe(4250);

    const empty = createMockSql(() => []);
    expect(await queryNextPricingTransitionDelayMs(empty.db)).toBeNull();
  });

  test("loadCompiledPricingPlan compiles plan, modifier names, and rate card metadata via @gateway/kernel", async () => {
    const modelId = fastUuidV7();
    const cardId = fastUuidV7();
    const modifierId = fastUuidV7();
    const { db } = createMockSql((sqlText) => {
      if (sqlText.includes("FROM public.models")) {
        return [
          {
            id: modelId,
            public_id: "gpt-store-test",
            context_window: 128_000,
            max_output_tokens: 16_384,
          },
        ];
      }
      if (sqlText.includes("FROM public.currencies")) {
        return [{ code: "USD", decimals: 9 }];
      }
      if (sqlText.includes("FROM public.fx_rate_versions")) {
        return [];
      }
      if (sqlText.includes("DISTINCT ON")) {
        return [
          {
            id: cardId,
            model_id: modelId,
            operation: "*",
            side: "CUSTOMER",
            currency: "USD",
            basis: "PROVIDER_USAGE",
            rates: { input_tokens: { numerator: "1000", denominator: "1" } },
            ceilings: { input_tokens: "128000" },
            pricing_spec: {},
            version: 1,
            source_digest: "a".repeat(64),
          },
        ];
      }
      if (sqlText.includes("FROM public.pricing_modifiers")) {
        return [
          {
            id: modifierId,
            name: "Night Discount",
            layer: "COMMERCIAL",
            kind: "MULTIPLIER",
            stacking: "MULTIPLY",
            priority: 10,
            enabled: true,
            effective_from: null,
            effective_to: null,
            time_windows: [],
            match: { side: "CUSTOMER", model_id: modelId },
            multiplier_numerator: "8",
            multiplier_denominator: "10",
            rate_card_price_version_id: null,
          },
        ];
      }
      return [];
    });

    const loaded = await loadCompiledPricingPlan(db, { ratedAtIso: "2026-06-01T00:00:00.000Z" });
    expect(loaded.modelsById.get(modelId)?.publicId).toBe("gpt-store-test");
    expect(loaded.modelsByPublicId.get("gpt-store-test")?.id).toBe(modelId);
    expect(loaded.modifierNamesById.get(modifierId)).toBe("Night Discount");
    expect(loaded.rateCardMetaByModelId.get(modelId)).toEqual({
      modelId,
      rateCardIds: [cardId],
      sourceDigests: ["a".repeat(64)],
    });
    expect(loaded.pricingPlan.cardsBySideModel.CUSTOMER.get("gpt-store-test")).toHaveLength(1);
  });

  test("computePriceVersionDigest and computePricingTablesDigest are deterministic and change-sensitive", () => {
    const modelA = fastUuidV7();
    const modelB = fastUuidV7();
    const baseInput = {
      modelId: modelA,
      operation: "*",
      side: "CUSTOMER" as const,
      currency: "USD",
      basis: "PROVIDER_USAGE",
      rates: { input_tokens: { numerator: "1000", denominator: "1" } },
      ceilings: { input_tokens: "128000" },
      pricingSpec: {},
      version: 1,
      effectiveFrom: "2026-01-01T00:00:00.000Z",
    };
    const digest1 = computePriceVersionDigest(baseInput);
    expect(digest1).toMatch(/^[0-9a-f]{64}$/);
    expect(computePriceVersionDigest({ ...baseInput })).toBe(digest1);
    expect(computePriceVersionDigest({ ...baseInput, version: 2 })).not.toBe(digest1);

    const tables: LoadedPricingTables = {
      currencyRows: [{ code: "USD", decimals: 9 }],
      fxRows: [],
      activePriceRows: [
        {
          id: fastUuidV7(),
          model_id: modelA,
          operation: "*",
          side: "CUSTOMER",
          currency: "USD",
          basis: "PROVIDER_USAGE",
          rates: { input_tokens: { numerator: "1000", denominator: "1" } },
          ceilings: { input_tokens: "128000" },
          pricing_spec: {},
          version: 1,
          source_digest: digest1,
        },
      ],
      referencedPriceRows: [],
      modifierRows: [
        {
          id: fastUuidV7(),
          name: "Promo A",
          layer: "COMMERCIAL",
          kind: "MULTIPLIER",
          stacking: "MULTIPLY",
          priority: 1,
          enabled: true,
          effective_from: null,
          effective_to: null,
          time_windows: [],
          match: {},
          multiplier_numerator: "9",
          multiplier_denominator: "10",
          rate_card_price_version_id: null,
        },
      ],
      overrideRows: [],
    };
    const specA = {
      id: modelA,
      publicId: "model-a",
      contextWindow: 128_000,
      maxOutputTokens: 8192,
    };
    const specB = {
      id: modelB,
      publicId: "model-b",
      contextWindow: 64_000,
      maxOutputTokens: 4096,
    };
    const mapAB = new Map([
      [modelA, specA],
      [modelB, specB],
    ]);
    const mapBA = new Map([
      [modelB, specB],
      [modelA, specA],
    ]);
    const tableDigest = computePricingTablesDigest(tables, mapAB);
    expect(tableDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(computePricingTablesDigest(tables, mapBA)).toBe(tableDigest);

    const renamedTables: LoadedPricingTables = {
      ...tables,
      modifierRows: [{ ...tables.modifierRows[0]!, name: "Promo B" }],
    };
    expect(computePricingTablesDigest(renamedTables, mapAB)).not.toBe(tableDigest);
  });
});

describe("connection pool profiles", () => {
  test("enforce plan §2.2 pool limits and role timeouts", () => {
    expect(DB_POOL_PROFILES.gateway).toEqual({
      max: 12,
      statementTimeoutMs: 3_000,
      idleInTransactionSessionTimeoutMs: 10_000,
      lockTimeoutMs: 5_000,
      applicationName: "stg-gateway",
    });
    expect(DB_POOL_PROFILES.console).toEqual({
      max: 12,
      statementTimeoutMs: 15_000,
      idleInTransactionSessionTimeoutMs: 10_000,
      lockTimeoutMs: 5_000,
      applicationName: "stg-console",
    });
    expect(DB_POOL_PROFILES.worker).toEqual({
      max: 4,
      statementTimeoutMs: 30_000,
      idleInTransactionSessionTimeoutMs: 10_000,
      lockTimeoutMs: 5_000,
      applicationName: "stg-worker",
    });
    expect(DB_POOL_PROFILES.migration).toEqual({
      max: 2,
      statementTimeoutMs: 900_000,
      idleInTransactionSessionTimeoutMs: 60_000,
      lockTimeoutMs: 15_000,
      applicationName: "stg-migration",
    });
  });

  test("createDbPool validates URL protocol, database name, and max override", () => {
    expect(() => createDbPool("http://127.0.0.1:5432/test", "gateway")).toThrow(
      "PostgreSQL connection URL",
    );
    expect(() => createDbPool("postgres://127.0.0.1:5432/", "gateway")).toThrow(
      "explicit PostgreSQL database name",
    );
    expect(() => createDbPool("postgres://127.0.0.1:5432/test", "gateway", { max: 0 })).toThrow(
      "positive integer",
    );
  });
});
