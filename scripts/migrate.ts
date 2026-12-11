import { createDatabase, migrate, SCHEMA_VERSION } from "@gateway/ledger";

const args = Bun.argv.slice(2);
if (args.length > 1 || (args.length === 1 && args[0] !== "--before-channel-lifecycle"))
  throw new Error("Expected --before-channel-lifecycle or no arguments");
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
