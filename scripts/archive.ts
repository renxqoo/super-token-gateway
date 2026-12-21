import {
  createDbPool,
  dropArchivedUsageChargesMonth,
  ensureUsageChargesPartitionRunway,
  exportUsageChargesMonth,
  prepareUsageChargesMonth,
  verifyUsageChargesArchive,
} from "@gateway/db";

const USAGE =
  "Usage: archive.ts <export <YYYY-MM> <outputDir> | verify <manifestPath> | drop <manifestPath> | runway [monthsAhead] | prepare <YYYY-MM>>";

function requireDatabaseUrl(): string {
  const url = process.env.DATABASE_URL?.trim();
  if (!url) {
    throw new Error("DATABASE_URL is required");
  }
  return url;
}

export async function runArchiveCli(argv: readonly string[]): Promise<void> {
  const [command, arg1, arg2] = argv;
  if (!command) {
    throw new Error(USAGE);
  }

  if (command === "verify") {
    if (!arg1) {
      throw new Error(USAGE);
    }
    const manifest = await verifyUsageChargesArchive(arg1);
    console.log(JSON.stringify({ command: "verify", verified: true, manifest }));
    return;
  }

  const db = createDbPool(requireDatabaseUrl(), "migration");
  try {
    if (command === "export") {
      if (!arg1 || !arg2) {
        throw new Error(USAGE);
      }
      const manifestPath = await exportUsageChargesMonth(db, arg1, arg2);
      console.log(JSON.stringify({ command: "export", month: arg1, manifest_path: manifestPath }));
      return;
    }

    if (command === "drop") {
      if (!arg1) {
        throw new Error(USAGE);
      }
      const result = await dropArchivedUsageChargesMonth(db, arg1);
      console.log(JSON.stringify({ command: "drop", ...result }));
      return;
    }

    if (command === "runway") {
      const monthsAhead = arg1 === undefined ? 3 : Number(arg1);
      if (!Number.isInteger(monthsAhead) || monthsAhead < 0 || monthsAhead > 24) {
        throw new RangeError("monthsAhead must be an integer between 0 and 24");
      }
      const months = await ensureUsageChargesPartitionRunway(db, monthsAhead);
      console.log(JSON.stringify({ command: "runway", months }));
      return;
    }

    if (command === "prepare") {
      if (!arg1) {
        throw new Error(USAGE);
      }
      const created = await prepareUsageChargesMonth(db, arg1);
      console.log(JSON.stringify({ command: "prepare", month: arg1, created }));
      return;
    }

    throw new Error(USAGE);
  } finally {
    await db.close();
  }
}

if (import.meta.main) {
  await runArchiveCli(Bun.argv.slice(2));
}
