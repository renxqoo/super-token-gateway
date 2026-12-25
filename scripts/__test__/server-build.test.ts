import { describe, expect, test } from "bun:test";
import { buildWorkerSpawnArgs } from "../../apps/gateway/src/main.ts";
import { parseBuildArgs } from "../build.ts";
import { parseHealthcheckArgs, runHealthcheck } from "../server-entry.ts";

describe("parseBuildArgs", () => {
  test("defaults to AOT flavor with frontends enabled", () => {
    expect(parseBuildArgs([])).toEqual({
      flavor: "aot",
      backendOnly: false,
      explain: false,
      aotOrder: null,
      aotRecordOrder: false,
    });
  });

  test("parses explicit ESM fallback, backend-only, explain, and PGO order flags", () => {
    expect(
      parseBuildArgs([
        "--flavor=esm",
        "--backend-only",
        "--explain=trim",
        "--aot-order=/tmp/order.txt",
        "--aot-record-order",
      ]),
    ).toEqual({
      flavor: "esm",
      backendOnly: true,
      explain: "trim",
      aotOrder: "/tmp/order.txt",
      aotRecordOrder: true,
    });

    expect(parseBuildArgs(["--flavor", "aot", "--explain"])).toEqual({
      flavor: "aot",
      backendOnly: false,
      explain: "text",
      aotOrder: null,
      aotRecordOrder: false,
    });
  });

  test("rejects unknown flags and invalid flavor or explain values", () => {
    expect(() => parseBuildArgs(["--flavor=bytecode"])).toThrow(/Unsupported --flavor/);
    expect(() => parseBuildArgs(["--explain=bogus"])).toThrow(/Unsupported --explain/);
    expect(() => parseBuildArgs(["--aot-order="])).toThrow(/requires a file path/);
    expect(() => parseBuildArgs(["--unknown-flag"])).toThrow(/Unknown build argument/);
  });
});

describe("healthcheck subcommand", () => {
  test("parses multiple http/https URLs and explicit timeout", () => {
    expect(
      parseHealthcheckArgs([
        "--timeout-ms=3500",
        "http://127.0.0.1:8092/readyz",
        "https://127.0.0.1:8093/readyz",
      ]),
    ).toEqual({
      timeoutMs: 3500,
      urls: ["http://127.0.0.1:8092/readyz", "https://127.0.0.1:8093/readyz"],
    });
  });

  test("rejects missing URLs, non-http schemes, and out-of-range timeouts", () => {
    expect(() => parseHealthcheckArgs([])).toThrow(/Usage: stg-server healthcheck/);
    expect(() => parseHealthcheckArgs(["ftp://127.0.0.1/readyz"])).toThrow(/Unsupported/);
    expect(() => parseHealthcheckArgs(["--timeout-ms=50", "http://127.0.0.1/readyz"])).toThrow(
      /Invalid --timeout-ms/,
    );
  });

  test("returns true only when every URL responds ok", async () => {
    const okFetch = async (input: string | URL | Request): Promise<Response> =>
      new Response("ok", { status: String(input).includes("8092") ? 200 : 204 });
    expect(
      await runHealthcheck(
        ["http://127.0.0.1:8092/readyz", "http://127.0.0.1:8093/readyz"],
        okFetch,
      ),
    ).toBe(true);

    const partialFailFetch = async (input: string | URL | Request): Promise<Response> =>
      new Response("status", { status: String(input).includes("8092") ? 200 : 503 });
    expect(
      await runHealthcheck(
        ["http://127.0.0.1:8092/readyz", "http://127.0.0.1:8093/readyz"],
        partialFailFetch,
      ),
    ).toBe(false);

    const networkErrorFetch = async (): Promise<Response> => {
      throw new Error("ECONNREFUSED");
    };
    expect(await runHealthcheck(["http://127.0.0.1:8080/readyz"], networkErrorFetch)).toBe(false);
  });
});

describe("buildWorkerSpawnArgs", () => {
  test("preserves script path when running from TypeScript source or ESM bundle", () => {
    expect(
      buildWorkerSpawnArgs(
        "/usr/local/bin/bun",
        ["/usr/local/bin/bun", "/app/dist/gateway/main.js"],
        "/app/dist/gateway/main.js",
      ),
    ).toEqual(["/usr/local/bin/bun", "/app/dist/gateway/main.js"]);
  });

  test("drops virtual $bunfs entrypoint and keeps subcommand when running from AOT binary", () => {
    expect(
      buildWorkerSpawnArgs(
        "/app/dist/bin/stg-server",
        ["bun", "/$bunfs/root/server-entry.ts", "gateway"],
        "/$bunfs/root/server-entry.ts",
      ),
    ).toEqual(["/app/dist/bin/stg-server", "gateway"]);
  });
});
