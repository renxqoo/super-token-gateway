import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const gatewayEntrypoint = "apps/gateway/src/main.ts";
const gatewayArgs = ["--mode=all-in-one"];
const children = new Set<ChildProcess>();
let buildDirectory: string | undefined;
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

try {
  const directory = process.argv.includes("--aot")
    ? await mkdtemp(join(tmpdir(), "stg-dev-aot-"))
    : undefined;
  buildDirectory = directory;
  if (directory && !stopping) {
    const executable = join(directory, "gateway");
    const status = await run(process.execPath, [
      "--no-env-file",
      "build",
      "--compile",
      "--aot",
      "--compile-in-place",
      "--no-compile-autoload-dotenv",
      "--outfile",
      executable,
      gatewayEntrypoint,
      "packages/plugin-engine/src/wasmtime-worker.ts",
      "apps/gateway/src/trace-writer.ts",
    ]);
    if (!stopping) {
      if (status !== 0) throw new Error("AOT build failed for Gateway");
      process.exitCode = await run(executable, gatewayArgs);
    }
  } else if (!stopping) {
    const exits = [
      run(process.execPath, ["apps/mock-providers/src/main.ts"]),
      run(process.execPath, [gatewayEntrypoint, ...gatewayArgs]),
    ];
    process.exitCode = await Promise.race(exits);
    shutdown();
    await Promise.all(exits);
  }
} finally {
  if (buildDirectory) await rm(buildDirectory, { recursive: true, force: true });
}
