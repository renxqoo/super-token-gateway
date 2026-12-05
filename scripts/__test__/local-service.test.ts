import { expect, test } from "bun:test";

const ledger = "postgresql://gateway:fixture-password@127.0.0.1:5432/stg_local";

function launch(service: "gateway" | "worker", database: string, internalDatabase?: string) {
  return Bun.spawnSync(
    [process.execPath, "--no-env-file", "scripts/local-service.ts", service, "--mode=all-in-one"],
    {
      env: {
        DATABASE_URL: database,
        ...(internalDatabase === undefined ? {} : { INTERNAL_DATABASE_URL: internalDatabase }),
        WORKER_DB_MAX: "1",
      },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
}

test.each(["gateway", "worker"] as const)(
  "%s local launch rejects a different ledger before starting the application",
  (service) => {
    const result = launch(service, ledger.replace("stg_local", "other_database"));
    expect(result.exitCode).toBe(1);
    expect(result.stderr.toString()).toContain(
      "DATABASE_URL must point to PostgreSQL 127.0.0.1:5432/stg_local",
    );
    expect(result.stderr.toString()).not.toContain("fixture-password");
  },
);

test.each([
  ledger.replace(":5432", ":5433"),
  ledger.replace("127.0.0.1", "localhost"),
  ledger + "?host=remote.example",
  "invalid-url",
  "",
])("a configured control database must address the local ledger", (control) => {
  const result = launch("gateway", ledger, control);
  expect(result.exitCode).toBe(1);
  expect(result.stderr.toString()).toContain(
    "INTERNAL_DATABASE_URL must point to PostgreSQL 127.0.0.1:5432/stg_local",
  );
  expect(result.stderr.toString()).not.toContain("fixture-password");
});

test("a local ledger reaches the normal Worker configuration checks", () => {
  const result = launch("worker", ledger.replace(":5432", ""));
  expect(result.exitCode).toBe(1);
  expect(result.stderr.toString()).toContain(
    "WORKER_DB_MAX must allow both leader and work connections",
  );
});
