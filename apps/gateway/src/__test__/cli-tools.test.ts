import { describe, expect, test } from "bun:test";
import {
  maybeRunGatewayTool,
  runGatewayArchive,
  runGatewayMigrate,
  runTraceDb,
} from "../cli-tools.ts";

describe("gateway multicall cli-tools dispatch and argument guardrails", () => {
  test("returns false for non-tool commands and validates migrate/archive/trace-db arguments", async () => {
    expect(await maybeRunGatewayTool([])).toBe(false);
    expect(await maybeRunGatewayTool(["--mode=gateway"])).toBe(false);

    await expect(runGatewayMigrate(["--unknown"])).rejects.toThrow(
      /Expected --before-channel-lifecycle/,
    );
    await expect(runGatewayArchive(["invalid"])).rejects.toThrow(/Usage:/);
    await expect(runGatewayArchive(["verify"])).rejects.toThrow(/Usage:/);
    await expect(runGatewayArchive(["drop"])).rejects.toThrow(/Usage:/);

    const prevDb = process.env.DATABASE_URL;
    const prevTrace = process.env.TRACE_DATABASE_URL;
    try {
      delete process.env.DATABASE_URL;
      await expect(runGatewayMigrate([])).rejects.toThrow(/DATABASE_URL is required/);
      await expect(runGatewayArchive(["drop", "/tmp/manifest.json"])).rejects.toThrow(/Usage:/);
      delete process.env.TRACE_DATABASE_URL;
      await expect(runTraceDb(["migrate"])).rejects.toThrow(/TRACE_DATABASE_URL is required/);

      process.env.DATABASE_URL = "postgres://u:p@127.0.0.1:5432/shared_db";
      process.env.TRACE_DATABASE_URL = "postgres://u:p@127.0.0.1:5432/shared_db";
      await expect(runTraceDb(["migrate"])).rejects.toThrow(/database dedicated to traces/);
    } finally {
      if (prevDb !== undefined) process.env.DATABASE_URL = prevDb;
      else delete process.env.DATABASE_URL;
      if (prevTrace !== undefined) process.env.TRACE_DATABASE_URL = prevTrace;
      else delete process.env.TRACE_DATABASE_URL;
    }
  });
});
