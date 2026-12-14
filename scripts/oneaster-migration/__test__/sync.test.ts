import { expect, test } from "bun:test";
import {
  assertDistinctDatabases,
  assertSafeSourceRestore,
  assertSafeTargetReset,
  buildRemoteDumpCommand,
  formatDatabaseSummary,
  parsePostgresUrl,
  parseSyncArgs,
  redactSecrets,
  resolvePgBin,
  splitPostgresPassword,
} from "../sync-lib.ts";

test("parseSyncArgs parses pull, backup, reset, drift, and check-live options and rejects conflicting or unsafe inputs", () => {
  const parsed = parseSyncArgs([
    "--pull-ssh",
    "oneaster",
    "--remote-db=oneaster_gateway",
    "--remote-pg-dump=/opt/pgsql-17/bin/pg_dump",
    "--remote-sudo-user=none",
    "--dump-file",
    ".local/custom.dump",
    "--backup-dir=.local/backups",
    "--reset-target",
    "--confirm-reset=stg_a,stg_b",
    "--allow-balance-drift",
    "--check-live",
    "--jobs=6",
  ]);
  expect(parsed).toEqual({
    help: false,
    dryRun: false,
    pullSsh: "oneaster",
    remoteDb: "oneaster_gateway",
    remotePgDump: "/opt/pgsql-17/bin/pg_dump",
    remoteSudoUser: null,
    includeBodies: false,
    dumpFile: ".local/custom.dump",
    restoreDump: null,
    backupDir: ".local/backups",
    resetTarget: true,
    confirmReset: "stg_a,stg_b",
    skipSchema: false,
    allowBalanceDrift: true,
    checkLive: true,
    restoreJobs: 6,
  });

  expect(() => parseSyncArgs(["--pull-ssh", "oneaster", "--restore-dump", "a.dump"])).toThrow(
    "not both",
  );
  expect(() => parseSyncArgs(["--pull-ssh", "oneaster;rm -rf /"])).toThrow("Unsafe SSH host");
  expect(() => parseSyncArgs(["--pull-ssh=-Fevil.conf"])).toThrow("Unsafe SSH host");
  expect(() => parseSyncArgs(["--pull-ssh", "-oProxyCommand=id"])).toThrow("Unsafe SSH host");
  expect(() => parseSyncArgs(["--pull-ssh", "-user@oneaster"])).toThrow("Unsafe SSH host");
  expect(() => parseSyncArgs(["--remote-db", "oneaster;DROP"])).toThrow(
    "Unsafe remote database name",
  );
  expect(() => parseSyncArgs(["--remote-pg-dump", "pg_dump && whoami"])).toThrow(
    "Unsafe remote pg_dump path",
  );
  expect(() => parseSyncArgs(["--jobs", "0"])).toThrow("Invalid --jobs");
  expect(() => parseSyncArgs(["--unknown-flag"])).toThrow("Unknown option");
});

test("database safety guards block shared source/target DBs, non-loopback restores, protected DBs, and unconfirmed remote resets", () => {
  const srcLocal = "postgres://admin:secret@127.0.0.1:5432/oneaster_raw";
  const ledgerLocal = "postgres://admin:secret@127.0.0.1:5432/stg_prod_local";
  const consoleLocal = "postgres://admin:secret@127.0.0.1:5432/stg_console_prod_local";
  const remoteSrc = "postgres://admin:secret@10.0.0.5:5432/oneaster_gateway";
  const remoteLedger = "postgres://admin:secret@10.0.0.5:5432/stg_prod";
  const remoteConsole = "postgres://admin:secret@10.0.0.5:5432/stg_console_prod";

  expect(() => assertDistinctDatabases(srcLocal, ledgerLocal, consoleLocal)).not.toThrow();
  expect(() => assertDistinctDatabases(ledgerLocal, ledgerLocal, consoleLocal)).toThrow(
    "cannot match",
  );
  expect(() => assertDistinctDatabases(srcLocal, ledgerLocal, ledgerLocal)).toThrow(
    "must be distinct",
  );

  expect(assertSafeSourceRestore(srcLocal, ledgerLocal, consoleLocal).dbName).toBe("oneaster_raw");
  expect(() => assertSafeSourceRestore(remoteSrc, ledgerLocal, consoleLocal)).toThrow(
    "non-loopback",
  );
  expect(() =>
    assertSafeSourceRestore("postgres://admin@127.0.0.1:5432/postgres", ledgerLocal, consoleLocal),
  ).toThrow("protected");

  expect(assertSafeTargetReset(srcLocal, ledgerLocal, consoleLocal, null).ledger.dbName).toBe(
    "stg_prod_local",
  );
  expect(() => assertSafeTargetReset(remoteSrc, remoteLedger, remoteConsole, null)).toThrow(
    "--confirm-reset=stg_prod,stg_console_prod",
  );
  expect(() =>
    assertSafeTargetReset(remoteSrc, remoteLedger, remoteConsole, "wrong,token"),
  ).toThrow("--confirm-reset mismatch");
  expect(
    assertSafeTargetReset(remoteSrc, remoteLedger, remoteConsole, "stg_prod,stg_console_prod")
      .consoleDb.dbName,
  ).toBe("stg_console_prod");
});

test("buildRemoteDumpCommand, formatDatabaseSummary, parsePostgresUrl, and resolvePgBin keep credentials redacted and commands safe", () => {
  expect(buildRemoteDumpCommand("oneaster_gateway", "/opt/pgsql-17/bin/pg_dump", "postgres")).toBe(
    "sudo -u postgres /opt/pgsql-17/bin/pg_dump -Fc -Z 6 --no-owner --no-acl --exclude-table-data=public.oneaster_team_text_bodies --exclude-table-data=public.system_tasks oneaster_gateway",
  );
  expect(buildRemoteDumpCommand("oneaster_gateway", "/opt/pgsql-17/bin/pg_dump", null, true)).toBe(
    "/opt/pgsql-17/bin/pg_dump -Fc -Z 6 --no-owner --no-acl oneaster_gateway",
  );

  const summary = formatDatabaseSummary("postgres://stg_admin:TopSecret123@127.0.0.1:5432/stg_db");
  expect(summary).toBe("postgres://stg_admin@127.0.0.1:5432/stg_db");
  expect(summary).not.toContain("TopSecret123");

  const parsed = parsePostgresUrl("postgresql://admin:pw@localhost:5433/stg_prod");
  expect(parsed.dbName).toBe("stg_prod");
  expect(parsed.isLoopback).toBe(true);
  expect(parsed.adminUrl).toBe("postgresql://admin:pw@localhost:5433/postgres");

  expect(resolvePgBin("psql", "/nonexistent/pg-tools-path")).toMatch(/psql$/);

  const split = splitPostgresPassword(
    "postgresql://stg_admin:Top%40Secret%3A123@db.internal:5432/stg_prod?sslmode=require",
  );
  expect(split.password).toBe("Top@Secret:123");
  expect(split.safeUrl).toBe("postgresql://stg_admin@db.internal:5432/stg_prod?sslmode=require");
  expect(split.safeUrl).not.toContain("Top");

  const redacted = redactSecrets(
    "psql: error connecting to postgres://admin:s3cr3t@127.0.0.1:5432/db with Top@Secret:123",
    [split.password],
  );
  expect(redacted).not.toContain("s3cr3t");
  expect(redacted).not.toContain("Top@Secret:123");
  expect(redacted).toContain("[REDACTED]");
});
