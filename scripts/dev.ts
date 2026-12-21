import { spawn, type ChildProcess } from "node:child_process";

const services = [
  "apps/mock-providers/src/main.ts",
  "apps/gateway/src/main.ts",
  "apps/worker/src/main.ts",
  "apps/console-api/src/main.ts",
] as const;

const children = new Set<ChildProcess>();
let stopping = false;

function run(command: string, args: readonly string[]): Promise<number> {
  const child = spawn(command, [...args], { stdio: "inherit", env: process.env });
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
  const exits = services.map((entry) => run(process.execPath, [entry]));
  process.exitCode = await Promise.race(exits);
  shutdown();
  await Promise.all(exits);
}
