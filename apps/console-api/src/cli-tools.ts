import { CONSOLE_SCHEMA_VERSION, createConsoleDatabase, migrateConsoleDb } from "./db/migrate.ts";
import { verifyConsoleDeployment } from "./verify-deployment.ts";

export async function runConsoleMigrate(args: readonly string[]): Promise<void> {
  if (args.length > 1 || (args.length === 1 && args[0] !== "--before-channel-lifecycle")) {
    throw new Error("Expected --before-channel-lifecycle or no arguments");
  }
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
}

async function runVerifyDeployment(): Promise<void> {
  const publicUrl = process.env.CONSOLE_ACCEPTANCE_PUBLIC_URL;
  const adminUrl = process.env.CONSOLE_ACCEPTANCE_ADMIN_URL;
  const adminAccessToken = process.env.CONSOLE_ACCEPTANCE_ADMIN_TOKEN;
  if (!publicUrl || !adminUrl || !adminAccessToken) {
    throw new Error(
      "Set CONSOLE_ACCEPTANCE_PUBLIC_URL, CONSOLE_ACCEPTANCE_ADMIN_URL and CONSOLE_ACCEPTANCE_ADMIN_TOKEN",
    );
  }
  console.log(
    JSON.stringify(
      await verifyConsoleDeployment({
        publicUrl,
        adminUrl,
        adminAccessToken,
        allowPublicLoopbackHttp: process.env.CONSOLE_ACCEPTANCE_ALLOW_PUBLIC_LOOPBACK_HTTP === "1",
      }),
    ),
  );
}

export async function maybeRunConsoleTool(argv: readonly string[]): Promise<boolean> {
  const [command, ...rest] = argv;
  if (command === "migrate") {
    await runConsoleMigrate(rest);
    return true;
  }
  if (command === "verify-deployment") {
    await runVerifyDeployment();
    return true;
  }
  return false;
}
