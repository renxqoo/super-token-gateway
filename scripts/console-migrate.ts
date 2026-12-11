import {
  CONSOLE_SCHEMA_VERSION,
  createConsoleDatabase,
  migrateConsoleDb,
} from "@gateway/console-api";

const args = Bun.argv.slice(2);
if (args.length > 1 || (args.length === 1 && args[0] !== "--before-channel-lifecycle"))
  throw new Error("Expected --before-channel-lifecycle or no arguments");
const targetVersion = args.length ? 2026121010 : CONSOLE_SCHEMA_VERSION;

const url = process.env.CONSOLE_MIGRATION_DATABASE_URL || process.env.CONSOLE_DATABASE_URL;
if (!url) throw new Error("CONSOLE_MIGRATION_DATABASE_URL or CONSOLE_DATABASE_URL is required");

const db = createConsoleDatabase(url, 4);
try {
  await migrateConsoleDb(db, targetVersion);
  console.log(JSON.stringify({ migrated: true, console_schema_version: targetVersion }));
} finally {
  await db.close();
}
