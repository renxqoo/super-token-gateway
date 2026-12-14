import { createConsoleDatabase, migrateConsoleDb } from "@gateway/console-api";
import { createDatabase } from "@gateway/ledger";

export async function withConsoleDb(
  run: (db: ReturnType<typeof createConsoleDatabase>) => Promise<void>,
  throughVersion: number,
) {
  const base = process.env.DATABASE_URL;
  if (!base) throw new Error("DATABASE_URL required");
  const name = `gateway_v4_console_mig_${crypto.randomUUID().replaceAll("-", "")}`;
  await using resources = new AsyncDisposableStack();
  const owner = createDatabase(base, 1);
  resources.defer(() => owner.close({ timeout: 1 }));
  await owner.unsafe(`CREATE DATABASE ${name}`);
  resources.defer(async () => {
    await owner.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  });
  const url = new URL(base);
  url.pathname = `/${name}`;
  const db = createConsoleDatabase(url.toString(), 4);
  resources.defer(() => db.close({ timeout: 1 }));
  await migrateConsoleDb(db, throughVersion);
  await run(db);
}
