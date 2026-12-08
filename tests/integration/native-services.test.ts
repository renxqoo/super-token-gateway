import { expect, test } from "bun:test";
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, symlink } from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDatabase } from "@gateway/ledger";

async function hasSharedMemorySegment(key: number, id: number) {
  const child = Bun.spawn(["ipcs", "-m"], { stdout: "pipe", stderr: "pipe" });
  const [code, table, error] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  expect(code, error).toBe(0);
  return table.split("\n").some((row) => {
    const [first, shmid, darwinKey] = row.trim().split(/\s+/);
    const reportedKey = first === "m" ? darwinKey : first;
    return reportedKey?.startsWith("0x") && Number(reportedKey) === key && Number(shmid) === id;
  });
}

test.each([1, 8, 13])(
  "native services start and stop over TCP independently of checkout length (%i segments)",
  async (segments) => {
    const root = await realpath(
      await mkdtemp(join(tmpdir(), "stg-" + "long-checkout-".repeat(segments))),
    );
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
      let sharedKey = -1;
      let sharedId = -1;
      safeToRemove = false;
      try {
        await run("start");
        const pidfile = await readFile(
          join(root, ".local/native-services/postgres/data/postmaster.pid"),
          "utf8",
        );
        const segment = pidfile
          .split("\n")[6]
          ?.trim()
          .match(/^(\d+)\s+(\d+)$/);
        expect(segment).toBeTruthy();
        sharedKey = Number(segment![1]);
        sharedId = Number(segment![2]);
        expect(await hasSharedMemorySegment(sharedKey, sharedId)).toBe(true);
        const db = createDatabase(databaseUrl, 1);
        try {
          expect((await db`SELECT current_database() AS name`)[0]?.name).toBe("native_check");
        } finally {
          await db.close();
        }
      } finally {
        await run("stop");
        safeToRemove = true;
      }
      for (const port of ports) {
        const connection = new Promise<void>((resolve, reject) => {
          const socket = createConnection({ host: "127.0.0.1", port });
          socket.once("connect", () => {
            socket.destroy();
            resolve();
          });
          socket.once("error", reject);
        });
        await expect(
          connection,
          `TCP port ${port} should refuse connections`,
        ).rejects.toMatchObject({
          code: "ECONNREFUSED",
        });
      }
      expect(await hasSharedMemorySegment(sharedKey, sharedId)).toBe(false);
      expect(await run("status")).toEqual({ postgres: "stopped", "admission-redis": "stopped" });
    } finally {
      await Promise.all(listeners.map((listener) => listener.stop(true)));
      if (safeToRemove) await rm(root, { recursive: true, force: true });
    }
  },
  45000,
);
