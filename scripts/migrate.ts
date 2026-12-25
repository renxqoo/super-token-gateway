import { SCHEMA_VERSION, createDbPool, migrateDatabase } from "@gateway/db";

export async function runMigrateCli(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error("DATABASE_URL is required");
  }

  const db = createDbPool(url, "migration");
  try {
    const version = await migrateDatabase(db, SCHEMA_VERSION);
    console.log(JSON.stringify({ migrated: true, schema_version: version }));
  } finally {
    await db.close();
  }
}

if (import.meta.main) {
  await runMigrateCli();
}
