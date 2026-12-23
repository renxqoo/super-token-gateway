import { expect, test } from "bun:test";

const localDb55442 = "postgresql://gateway:fixture-password@127.0.0.1:55442/stg_local";
const localDb5432 = "postgresql://gateway:fixture-password@127.0.0.1:5432/stg_local";
const expectedError =
  "DATABASE_URL must point to PostgreSQL 127.0.0.1:55442/stg_local or 127.0.0.1:5432/stg_local";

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
    const result = launch(service, localDb55442.replace("stg_local", "other_database"));
    expect(result.exitCode).toBe(1);
    expect(result.stderr.toString()).toContain(expectedError);
    expect(result.stderr.toString()).not.toContain("fixture-password");
  },
);

test.each([
  localDb5432.replace(":5432", ":5433"),
  localDb55442.replace(":55442", ":55443"),
  localDb55442.replace("127.0.0.1", "localhost"),
  localDb55442 + "?host=remote.example",
  localDb55442 + "?port=5433",
  "invalid-url",
  "",
])(
  "DATABASE_URL rejects non-local hosts, other ports, or other database names (%s)",
  (candidate) => {
    const result = launch("gateway", candidate);
    expect(result.exitCode).toBe(1);
    expect(result.stderr.toString()).toContain(expectedError);
    expect(result.stderr.toString()).not.toContain("fixture-password");
  },
);

test.each([
  ["setup:local 55442", localDb55442],
  ["standard 5432", localDb5432],
  ["implicit default port", localDb5432.replace(":5432", "")],
])(
  "local stg_local database (%s) passes guard and reaches normal Worker config checks",
  (_label, candidate) => {
    const result = launch("worker", candidate);
    expect(result.exitCode).toBe(1);
    expect(result.stderr.toString()).toContain("WORKER_DB_MAX must be an integer between 3 and 16");
  },
);
