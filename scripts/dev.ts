import { spawn, type ChildProcess } from "node:child_process";

const services: readonly { readonly entry: string; readonly env: NodeJS.ProcessEnv }[] = [
  { entry: "apps/mock-providers/src/main.ts", env: { ...process.env } },
  {
    entry: "apps/gateway/src/main.ts",
    env: { ...process.env, PORT: process.env.PORT?.trim() || "8080" },
  },
  {
    entry: "apps/worker/src/main.ts",
    env: {
      ...process.env,
      WORKER_HEALTH_PORT: process.env.WORKER_HEALTH_PORT?.trim() || "8082",
    },
  },
  { entry: "apps/console-api/src/main.ts", env: { ...process.env } },
];

const children = new Set<ChildProcess>();
let stopping = false;

function run(command: string, args: readonly string[], env: NodeJS.ProcessEnv): Promise<number> {
  const child = spawn(command, [...args], { stdio: "inherit", env });
  children.add(child);
  return new Promise((resolve) => {
    child.once("exit", (code) => {
      children.delete(child);
      resolve(code ?? (stopping ? 0 : 1));
    });
    child.once("error", (error) => {
      children.delete(child);
      console.error(error.message);
      resolve(1);
    });
  });
}

function shutdown(): void {
  stopping = true;
  for (const child of children) child.kill("SIGTERM");
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

if (!stopping) {
  const exits = services.map((service) => run(process.execPath, [service.entry], service.env));
  process.exitCode = await Promise.race(exits);
  shutdown();
  await Promise.all(exits);
}
