import process from "node:process";

const service = process.argv[2];
if (service !== "gateway" && service !== "worker" && service !== "console-api") {
  throw new Error("Select the gateway, worker, or console-api local service");
}

function assertLocalDatabase(name: string, value: string | undefined): void {
  const url = value ? URL.parse(value) : null;
  if (
    !url ||
    (url.protocol !== "postgres:" && url.protocol !== "postgresql:") ||
    url.hostname !== "127.0.0.1" ||
    (url.port !== "" && url.port !== "5432" && url.port !== "55442") ||
    url.pathname !== "/stg_local" ||
    ["host", "hostaddr", "port", "dbname", "database"].some((key) => url.searchParams.has(key))
  ) {
    throw new Error(
      `${name} must point to PostgreSQL 127.0.0.1:55442/stg_local or 127.0.0.1:5432/stg_local`,
    );
  }
}

assertLocalDatabase("DATABASE_URL", process.env.DATABASE_URL);

process.argv.splice(2, 1);
if (service === "gateway") {
  const { startGateway } = await import("../apps/gateway/src/main.ts");
  await startGateway();
} else if (service === "worker") {
  const { startWorker } = await import("../apps/worker/src/main.ts");
  await startWorker();
} else {
  const { startConsoleApi } = await import("../apps/console-api/src/main.ts");
  await startConsoleApi();
}
