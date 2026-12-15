import { describe, expect, test } from "bun:test";
import { maybeRunConsoleTool, runConsoleMigrate } from "../cli-tools.ts";

describe("console-api multicall cli-tools dispatch and argument guardrails", () => {
  test("returns false for server startup args and validates migrate/verify-deployment inputs", async () => {
    expect(await maybeRunConsoleTool([])).toBe(false);
    expect(await maybeRunConsoleTool(["--port=8092"])).toBe(false);
    await expect(runConsoleMigrate(["--bogus"])).rejects.toThrow(
      /Expected --before-channel-lifecycle/,
    );

    const prevMig = process.env.CONSOLE_MIGRATION_DATABASE_URL;
    const prevDb = process.env.CONSOLE_DATABASE_URL;
    const prevPub = process.env.CONSOLE_ACCEPTANCE_PUBLIC_URL;
    try {
      delete process.env.CONSOLE_MIGRATION_DATABASE_URL;
      delete process.env.CONSOLE_DATABASE_URL;
      await expect(runConsoleMigrate([])).rejects.toThrow(
        /CONSOLE_MIGRATION_DATABASE_URL or CONSOLE_DATABASE_URL is required/,
      );
      delete process.env.CONSOLE_ACCEPTANCE_PUBLIC_URL;
      await expect(maybeRunConsoleTool(["verify-deployment"])).rejects.toThrow(
        /CONSOLE_ACCEPTANCE_PUBLIC_URL/,
      );
    } finally {
      if (prevMig !== undefined) process.env.CONSOLE_MIGRATION_DATABASE_URL = prevMig;
      else delete process.env.CONSOLE_MIGRATION_DATABASE_URL;
      if (prevDb !== undefined) process.env.CONSOLE_DATABASE_URL = prevDb;
      else delete process.env.CONSOLE_DATABASE_URL;
      if (prevPub !== undefined) process.env.CONSOLE_ACCEPTANCE_PUBLIC_URL = prevPub;
      else delete process.env.CONSOLE_ACCEPTANCE_PUBLIC_URL;
    }
  });
});
