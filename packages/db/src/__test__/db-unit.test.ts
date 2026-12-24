import { describe, expect, test } from "bun:test";
import { getTableColumns, getTableName } from "drizzle-orm";
import {
  DB_POOL_PROFILES,
  MIGRATION_MANIFEST,
  NIL_UUID,
  SCHEMA_VERSION,
  createDbPool,
  fastUuidV7,
  userTables,
  verifyMigrationChecksums,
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
  test("contains 0001 through 0010 migrations matching SCHEMA_VERSION and verified SHA-256", async () => {
    expect(SCHEMA_VERSION).toBe(2026122501);
    expect(MIGRATION_MANIFEST.migrations).toHaveLength(10);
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

    const verified = await verifyMigrationChecksums();
    expect(verified).toHaveLength(10);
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
  });

  test("index entry points use explicit exports without export *", async () => {
    for (const rel of ["../index.ts", "../schema/index.ts"]) {
      const source = await Bun.file(new URL(rel, import.meta.url)).text();
      expect(source).not.toMatch(/\bexport\s*\*/);
    }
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
