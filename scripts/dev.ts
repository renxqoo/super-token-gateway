import { spawn, type ChildProcess } from "node:child_process";

const gatewayEntrypoint = "apps/gateway/src/main.ts";
const gatewayArgs = ["--mode=all-in-one"];
const children = new Set<ChildProcess>();
let stopping = false;

function run(command: string, args: string[]): Promise<number> {
  const child = spawn(command, args, { stdio: "inherit", env: process.env });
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
  const exits = [
    run(process.execPath, ["apps/mock-providers/src/main.ts"]),
    run(process.execPath, [gatewayEntrypoint, ...gatewayArgs]),
  ];
  process.exitCode = await Promise.race(exits);
  shutdown();
  await Promise.all(exits);
}
