import { SQL } from "bun";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
  SCHEMA_VERSION,
  assertServiceRole,
  createDatabase,
  dropArchivedBillingChargesMonth,
  exportLedgerArchive,
  migrate,
  verifyLedgerArchive,
} from "@gateway/ledger";
import { createTraceStore } from "./trace-storage.ts";

async function readTraceSchemaSql(): Promise<string> {
  const envFile = process.env.STG_TRACE_SCHEMA_FILE;
  if (envFile && existsSync(envFile)) return Bun.file(envFile).text();
  const execDir = dirname(process.execPath);
  for (const candidate of [
    resolve(execDir, "../trace-schema.sql"),
    resolve(execDir, "trace-schema.sql"),
    new URL("./trace-schema.sql", import.meta.url),
    new URL("../../../infra/postgres/trace-schema.sql", import.meta.url),
    new URL("../tools/trace-schema.sql", import.meta.url),
  ]) {
    if (existsSync(candidate)) return Bun.file(candidate).text();
  }
  throw new Error("Trace schema SQL file is missing from this build");
}

export async function runGatewayMigrate(args: readonly string[]): Promise<void> {
  if (args.length > 1 || (args.length === 1 && args[0] !== "--before-channel-lifecycle")) {
    throw new Error("Expected --before-channel-lifecycle or no arguments");
  }
  const targetVersion = args.length ? 2026121006 : SCHEMA_VERSION;
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required");
  const db = createDatabase(url, 4);
  try {
    await migrate(db, targetVersion);
    console.log(JSON.stringify({ migrated: true, schema_version: targetVersion }));
  } finally {
    await db.close();
  }
}

export async function runGatewayArchive(args: readonly string[]): Promise<void> {
  const command = args[0];
  if (command === "verify") {
    const manifestPath = args[1];
    if (!manifestPath) throw new Error("Usage: stg-gateway archive verify <manifest.json>");
    const verified = await verifyLedgerArchive(manifestPath);
    console.log(JSON.stringify({ verified: true, ...verified }));
    return;
  }
  if (command === "export") {
    const month = args[1];
    const directory = args[2];
    const url = process.env.DATABASE_URL;
    if (!url || !month || !directory) {
      throw new Error("Usage: DATABASE_URL=... stg-gateway archive export <YYYY-MM> <directory>");
    }
    const db = createDatabase(url, 2);
    try {
      if (process.env.NODE_ENV === "production") await assertServiceRole(db, "stg_audit");
      const manifestPath = await exportLedgerArchive(db, month, directory);
      console.log(JSON.stringify({ exported: true, manifest: manifestPath }));
    } finally {
      await db.close();
    }
    return;
  }
  if (command === "drop") {
    const manifestPath = args[1];
    const url = process.env.DATABASE_URL;
    if (!url || !manifestPath) {
      throw new Error("Usage: DATABASE_URL=... stg-gateway archive drop <manifest.json>");
    }
    const db = createDatabase(url, 2);
    try {
      if (process.env.NODE_ENV === "production") await assertServiceRole(db, "stg_control");
      const result = await dropArchivedBillingChargesMonth(db, manifestPath);
      console.log(JSON.stringify(result));
    } finally {
      await db.close();
    }
    return;
  }
  throw new Error(
    "Usage: stg-gateway archive export <YYYY-MM> <directory> | stg-gateway archive verify <manifest.json> | stg-gateway archive drop <manifest.json>",
  );
}

export async function runTraceDb(args: readonly string[]): Promise<void> {
  const databaseUrl = process.env.TRACE_DATABASE_URL;
  if (!databaseUrl) throw new Error("TRACE_DATABASE_URL is required");
  const target = new URL(databaseUrl);
  const ledger = process.env.DATABASE_URL;
  const targetDatabase = decodeURIComponent(target.pathname.slice(1));
  if (
    !targetDatabase ||
    (ledger && decodeURIComponent(new URL(ledger).pathname.slice(1)) === targetDatabase)
  ) {
    throw new Error("Use a database dedicated to traces");
  }
  const [action, identifier] = args;
  if (action === "migrate") {
    const sql = new SQL({ url: target.toString(), max: 1 });
    try {
      await sql.begin(async (tx) => {
        const [guard] = await tx`SELECT current_database()=${targetDatabase} AS expected,
          to_regclass('public.billing_holds') IS NULL
            AND to_regclass('public.console_schema_migrations') IS NULL AS isolated`;
        if (!guard?.expected || !guard.isolated) {
          throw new Error("Use a database dedicated to traces");
        }
        await tx.unsafe(await readTraceSchemaSql());
      });
      console.log(JSON.stringify({ migrated: true }));
    } finally {
      await sql.close();
    }
    return;
  }
  if (
    action === "read" &&
    identifier &&
    (/^[0-9a-f]{32}$/.test(identifier) ||
      /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(identifier))
  ) {
    const store = createTraceStore(databaseUrl, Number(process.env.TRACE_DB_TIMEOUT_MS ?? 2500));
    try {
      console.log(JSON.stringify(await store.read(identifier)));
    } finally {
      await store.close();
    }
    return;
  }
  throw new Error("Usage: stg-gateway trace-db migrate | read TRACE_ID_OR_REQUEST_ID");
}

export async function maybeRunGatewayTool(argv: readonly string[]): Promise<boolean> {
  const [command, ...rest] = argv;
  if (command === "migrate") {
    await runGatewayMigrate(rest);
    return true;
  }
  if (command === "archive") {
    await runGatewayArchive(rest);
    return true;
  }
  if (command === "trace-db") {
    await runTraceDb(rest);
    return true;
  }
  return false;
}
