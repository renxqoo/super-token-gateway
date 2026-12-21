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
  "api_key_spend_buckets",
  "api_keys",
  "channel_keys",
  "channels",
  "invoices",
  "model_routes",
  "models",
  "oauth_accounts",
  "org_invitations",
  "org_members",
  "organizations",
  "payment_orders",
  "payment_refunds",
  "plans",
  "platform_settings",
  "pricing_catalog",
  "redeem_code_claims",
  "redeem_codes",
  "referral_rewards",
  "sessions",
  "subscriptions",
  "usage_charges",
  "usage_charges_archived_months",
  "usage_daily_rollups",
  "users",
  "wallet_grants",
  "wallet_transactions",
  "wallets",
];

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
  test("contains single baseline migration matching SCHEMA_VERSION and verified SHA-256", async () => {
    expect(SCHEMA_VERSION).toBe(2026122110);
    expect(MIGRATION_MANIFEST.migrations).toHaveLength(1);
    expect(MIGRATION_MANIFEST.migrations[0]?.version).toBe(2026122110);
    expect(MIGRATION_MANIFEST.migrations[0]?.files).toHaveLength(1);

    const verified = await verifyMigrationChecksums();
    expect(verified).toHaveLength(1);
    const baseline = verified[0]!.files[0]!;
    expect(baseline.path).toBe("./migrations/0001_v6_baseline.sql");
    const recomputed = new Bun.CryptoHasher("sha256").update(baseline.source).digest("hex");
    expect(recomputed).toBe(baseline.checksum);

    const sqlFiles = await Array.fromAsync(
      new Bun.Glob("*.sql").scan(new URL("../migrations", import.meta.url).pathname),
    );
    expect(sqlFiles.map((file) => `./migrations/${file}`).sort()).toEqual([baseline.path]);
  });

  test("rejects unknown target migration version", async () => {
    await expect(verifyMigrationChecksums(1999010101)).rejects.toThrow(
      "Unknown database migration version",
    );
  });
});

describe("29-table Drizzle schema parity and explicit exports", () => {
  test("exports exact 29 user tables matching 0001_v6_baseline.sql tables and columns", async () => {
    const drizzleTables = Object.values(userTables);
    expect(drizzleTables).toHaveLength(29);

    const drizzleNames: string[] = drizzleTables.map((table) => getTableName(table)).sort();
    expect(drizzleNames).toEqual(EXPECTED_USER_TABLES);

    const baselineSql = await Bun.file(
      new URL("../migrations/0001_v6_baseline.sql", import.meta.url),
    ).text();
    const sqlTables = [
      ...baselineSql.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?public\.(\w+)\s*\(/g),
    ]
      .map((match) => match[1]!)
      .sort();
    expect(sqlTables).toEqual([...EXPECTED_USER_TABLES, "schema_migrations"].sort());

    for (const table of drizzleTables) {
      const tableName = getTableName(table);
      const blockMatch = new RegExp(
        `CREATE TABLE public\\.${tableName}\\s*\\(([\\s\\S]*?)\\n\\)(?:\\s*PARTITION BY[^;]*)?;`,
      ).exec(baselineSql);
      expect(blockMatch, `Missing SQL definition for ${tableName}`).not.toBeNull();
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
      const sqlColumns = bodyLines.map((line) => line.split(/\s+/)[0]!).sort();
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
