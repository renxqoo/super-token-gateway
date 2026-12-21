import { expect, test } from "bun:test";

const localDb = "postgresql://gateway:fixture-password@127.0.0.1:5432/stg_local";

function launch(service: "gateway" | "worker" | "console-api", database: string) {
  return Bun.spawnSync([process.execPath, "--no-env-file", "scripts/local-service.ts", service], {
    env: {
      DATABASE_URL: database,
      WORKER_DB_MAX: "1",
    },
    stdout: "pipe",
    stderr: "pipe",
  });
}

test.each(["gateway", "worker", "console-api"] as const)(
  "%s local launch rejects a different database before starting the application",
  (service) => {
    const result = launch(service, localDb.replace("stg_local", "other_database"));
    expect(result.exitCode).toBe(1);
    expect(result.stderr.toString()).toContain(
      "DATABASE_URL must point to PostgreSQL 127.0.0.1:5432/stg_local",
    );
    expect(result.stderr.toString()).not.toContain("fixture-password");
  },
);

test.each([
  localDb.replace(":5432", ":5433"),
  localDb.replace("127.0.0.1", "localhost"),
  localDb + "?host=remote.example",
  "invalid-url",
  "",
])("DATABASE_URL must strictly address the local stg_local database", (candidate) => {
  const result = launch("gateway", candidate);
  expect(result.exitCode).toBe(1);
  expect(result.stderr.toString()).toContain(
    "DATABASE_URL must point to PostgreSQL 127.0.0.1:5432/stg_local",
  );
  expect(result.stderr.toString()).not.toContain("fixture-password");
});

test("a local database reaches the normal Worker configuration checks", () => {
  const result = launch("worker", localDb.replace(":5432", ""));
  expect(result.exitCode).toBe(1);
  expect(result.stderr.toString()).toContain("WORKER_DB_MAX must be an integer between 3 and 4");
});
