import { SCHEMA_VERSION } from "@gateway/db";
import { startConsoleApi } from "../apps/console-api/src/main.ts";
import { startGateway } from "../apps/gateway/src/main.ts";
import { startMockProviders } from "../apps/mock-providers/src/main.ts";
import { startWorker } from "../apps/worker/src/main.ts";
import { runArchiveCli } from "./archive.ts";
import { runMigrateCli } from "./migrate.ts";

export const SERVER_SUBCOMMANDS = [
  "gateway",
  "worker",
  "console-api",
  "mock-providers",
  "migrate",
  "archive",
  "healthcheck",
] as const;

export type ServerSubcommand = (typeof SERVER_SUBCOMMANDS)[number];

const USAGE = `Usage: stg-server <${SERVER_SUBCOMMANDS.join("|")}> [args...] | --version | --help`;

export type HealthcheckArgs = {
  readonly urls: readonly string[];
  readonly timeoutMs: number;
};

export function parseHealthcheckArgs(args: readonly string[]): HealthcheckArgs {
  let timeoutMs = 2_000;
  const urls: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const token = args[i]!;
    if (token.startsWith("--timeout-ms=")) {
      const parsed = Number(token.slice("--timeout-ms=".length));
      if (!Number.isInteger(parsed) || parsed < 100 || parsed > 60_000) {
        throw new RangeError(`Invalid --timeout-ms value: ${token}`);
      }
      timeoutMs = parsed;
      continue;
    }
    if (token === "--timeout-ms") {
      const next = args[++i];
      const parsed = Number(next);
      if (!next || !Number.isInteger(parsed) || parsed < 100 || parsed > 60_000) {
        throw new RangeError(`Invalid --timeout-ms value: ${String(next)}`);
      }
      timeoutMs = parsed;
      continue;
    }
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(token);
    } catch {
      throw new Error(`Invalid healthcheck URL: ${token}`);
    }
    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
      throw new Error(`Unsupported healthcheck URL protocol: ${token}`);
    }
    urls.push(parsedUrl.toString());
  }
  if (urls.length === 0) {
    throw new Error("Usage: stg-server healthcheck [--timeout-ms=2000] <url> [url...]");
  }
  return { urls, timeoutMs };
}

export async function runHealthcheck(
  args: readonly string[],
  fetchImpl: (input: string | URL | Request, init?: RequestInit) => Promise<Response> = fetch,
): Promise<boolean> {
  const { urls, timeoutMs } = parseHealthcheckArgs(args);
  const results = await Promise.all(
    urls.map(async (url) => {
      try {
        const res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
        return res.ok;
      } catch {
        return false;
      }
    }),
  );
  return results.every(Boolean);
}

export async function runServerCli(argv: readonly string[]): Promise<number | null> {
  const [command, ...rest] = argv;
  if (!command || command === "--help" || command === "-h") {
    console.log(USAGE);
    return command ? 0 : 1;
  }
  if (command === "--version" || command === "-v") {
    console.log(
      JSON.stringify({
        binary: "stg-server",
        bun_version: Bun.version,
        schema_version: SCHEMA_VERSION,
        subcommands: SERVER_SUBCOMMANDS,
      }),
    );
    return 0;
  }
  switch (command) {
    case "gateway":
      await startGateway();
      return null;
    case "worker":
      await startWorker();
      return null;
    case "console-api":
      await startConsoleApi();
      return null;
    case "mock-providers":
      startMockProviders();
      return null;
    case "migrate":
      await runMigrateCli();
      return 0;
    case "archive":
      await runArchiveCli(rest);
      return 0;
    case "healthcheck": {
      const healthy = await runHealthcheck(rest);
      return healthy ? 0 : 1;
    }
    default:
      console.error(`Unknown subcommand: ${command}\n${USAGE}`);
      return 1;
  }
}

if (import.meta.main) {
  const exitCode = await runServerCli(Bun.argv.slice(2));
  if (exitCode !== null) {
    process.exit(exitCode);
  }
}
