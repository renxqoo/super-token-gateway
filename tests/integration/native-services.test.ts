import { expect, test } from "bun:test";
import { copyFile, mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDatabase } from "@gateway/ledger";

test("native services start and stop over TCP in a checkout longer than a Unix socket path", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "stg-" + "long-checkout-".repeat(8))));
  const script = join(root, "scripts/native-services.ts");
  const repo = new URL("../../", import.meta.url);
  const listen = (port: number) =>
    Bun.serve({ hostname: "127.0.0.1", port, fetch: () => new Response() });
  const listeners: ReturnType<typeof listen>[] = [];
  const env = { ...process.env };
  let safeToRemove = true;
  async function run(action: string) {
    const child = Bun.spawn([process.execPath, script, action], {
      env,
      stdout: "pipe",
      stderr: "pipe",
    });
    const [code, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    expect(code, `${action} in ${root}\n${stderr}`).toBe(0);
    return JSON.parse(stdout).services;
  }
  try {
    await mkdir(join(root, "scripts"));
    await copyFile(new URL("scripts/native-services.ts", repo), script);
    await symlink(new URL("node_modules", repo), join(root, "node_modules"), "dir");
    for (let i = 0; i < 2; i++) listeners.push(listen(0));
    const ports = listeners.map((listener) => listener.port!);
    const databaseUrl = `postgres://fixture:fixture@127.0.0.1:${ports[0]}/native_check`;
    env.DATABASE_URL = databaseUrl;
    env.REDIS_URL = `redis://127.0.0.1:${ports[1]}`;
    await Promise.all(listeners.splice(0).map((listener) => listener.stop(true)));
    safeToRemove = false;
    try {
      await run("start");
      const db = createDatabase(databaseUrl, 1);
      try {
        expect((await db`SELECT current_database() AS name`)[0]?.name).toBe("native_check");
      } finally {
        await db.close();
      }
    } finally {
      await run("stop");
      for (const port of ports) listeners.push(listen(port));
      safeToRemove = true;
    }
    expect(await run("status")).toEqual({ postgres: "stopped", "admission-redis": "stopped" });
  } finally {
    await Promise.all(listeners.map((listener) => listener.stop(true)));
    if (safeToRemove) await rm(root, { recursive: true, force: true });
  }
}, 45000);
