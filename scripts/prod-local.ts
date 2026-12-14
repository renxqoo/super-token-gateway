import process from "node:process";
import { parsePostgresUrl } from "./oneaster-migration/sync-lib.ts";

function assertLoopbackDatabaseEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`${name} is required in .env.prod`);
  }
  const parsed = parsePostgresUrl(value);
  if (!parsed.isLoopback) {
    throw new Error(
      `Refusing to run prod-local against non-loopback ${name} host ${parsed.host}/${parsed.dbName}`,
    );
  }
  return value;
}

assertLoopbackDatabaseEnv("DATABASE_URL");
const workerDbUrl = assertLoopbackDatabaseEnv("WORKER_DATABASE_URL");
assertLoopbackDatabaseEnv("CONSOLE_DATABASE_URL");

const specs = [
  {
    name: "gateway",
    cmd: ["bun", "--no-env-file", "apps/gateway/src/main.ts"],
    env: { ...process.env },
  },
  {
    name: "worker",
    cmd: ["bun", "--no-env-file", "apps/worker/src/main.ts"],
    env: { ...process.env, DATABASE_URL: workerDbUrl },
  },
  {
    name: "console-api",
    cmd: ["bun", "--no-env-file", "apps/console-api/src/main.ts"],
    env: { ...process.env },
  },
];

const children = specs.map((spec) => {
  const child = Bun.spawn(spec.cmd, {
    env: spec.env,
    stdout: "inherit",
    stderr: "inherit",
  });
  return { name: spec.name, proc: child };
});

let stopping = false;
let exitCode = 0;

function stopAll(code = 0) {
  if (stopping) return;
  stopping = true;
  exitCode = code;
  process.exitCode = code;
  for (const child of children) {
    try {
      child.proc.kill("SIGTERM");
    } catch {
      void 0;
    }
  }
}

process.on("SIGINT", () => stopAll(0));
process.on("SIGTERM", () => stopAll(0));

await Promise.race(
  children.map(async (child) => {
    const code = await child.proc.exited;
    if (!stopping) {
      console.error(`[prod-local] ${child.name} exited unexpectedly with code ${code}`);
      stopAll(code || 1);
    }
  }),
);

let killTimer: ReturnType<typeof setTimeout> | undefined;
await Promise.race([
  Promise.allSettled(children.map((child) => child.proc.exited)),
  new Promise<void>((resolve) => {
    killTimer = setTimeout(() => {
      for (const child of children) {
        try {
          child.proc.kill("SIGKILL");
        } catch {
          void 0;
        }
      }
      resolve();
    }, 5_000);
  }),
]);
if (killTimer) clearTimeout(killTimer);
process.exit(exitCode);
