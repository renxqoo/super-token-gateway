import process from "node:process";

const service = process.argv[2];
if (service !== "gateway" && service !== "worker") {
  throw new Error("Select the gateway or worker local service");
}

function assertLocalLedger(name: string, value: string | undefined): void {
  const url = value ? URL.parse(value) : null;
  if (
    !url ||
    (url.protocol !== "postgres:" && url.protocol !== "postgresql:") ||
    url.hostname !== "127.0.0.1" ||
    (url.port !== "" && url.port !== "5432") ||
    url.pathname !== "/stg_local" ||
    ["host", "hostaddr", "port", "dbname", "database"].some((key) => url.searchParams.has(key))
  ) {
    throw new Error(`${name} must point to PostgreSQL 127.0.0.1:5432/stg_local`);
  }
}

assertLocalLedger("DATABASE_URL", process.env.DATABASE_URL);
if (process.env.INTERNAL_DATABASE_URL !== undefined) {
  assertLocalLedger("INTERNAL_DATABASE_URL", process.env.INTERNAL_DATABASE_URL);
}

process.argv.splice(2, 1);
if (service === "gateway") await import("../apps/gateway/src/main.ts");
else await import("../apps/worker/src/main.ts");
