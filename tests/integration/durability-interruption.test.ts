import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDatabase } from "@gateway/ledger";

const children = ["mock-providers", "worker", "gateway"];

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
}

test.each([
  ["SIGINT", 130],
  ["SIGTERM", 143],
] as const)(
  "property: durability interruption by %s removes its child processes, databases and artifacts",
  async (signal, exitCode) => {
    const database = process.env.DATABASE_URL;
    if (!database) throw new Error("DATABASE_URL required");
    const root = await mkdtemp(join(tmpdir(), "durability-interruption-fixture-"));
    const scratch = join(root, "scratch");
    const admin = createDatabase(database, 1);
    let proc: ReturnType<typeof Bun.spawn> | undefined;
    const pids: number[] = [];
    let names: string[] = [];
    try {
      await mkdir(scratch);
      for (const service of children) {
        await mkdir(join(root, "dist", service), { recursive: true });
        await Bun.write(
          join(root, "dist", service, "main.js"),
          `
          await Bun.write(${JSON.stringify(service + ".pid")}, String(process.pid));
          setInterval(() => {}, 1000);
        `,
        );
      }
      await Bun.write(
        join(root, "dist/tools/migrate.js"),
        `
        await Bun.write("database-name", new URL(process.env.DATABASE_URL).pathname.slice(1));
      `,
      );
      proc = Bun.spawn(
        [process.execPath, new URL("../../scripts/verify-durability.ts", import.meta.url).pathname],
        {
          cwd: root,
          env: { ...process.env, TMPDIR: scratch },
          stdout: "ignore",
          stderr: "ignore",
        },
      );
      const deadline = performance.now() + 5000;
      let workDir: string | undefined;
      while (performance.now() < deadline) {
        const paths = await readdir(scratch);
        if (paths.length && paths[0]!.startsWith("stg-durability-")) {
          workDir = join(scratch, paths[0]!);
          const started = await readdir(workDir);
          if (children.every((service) => started.includes(service + ".pid"))) break;
        }
        await Bun.sleep(10);
      }
      if (!workDir) throw new Error("Durability fixture did not create its working directory");
      for (const service of children) {
        pids.push(Number(await readFile(join(workDir, service + ".pid"), "utf8")));
      }
      const target = await readFile(join(workDir, "database-name"), "utf8");
      if (!/^gateway_v4_dur_[0-9a-f]{12}$/.test(target))
        throw new Error("Invalid fixture database name");
      names = [target, `${target}_restored`];
      const databases = () =>
        admin`SELECT datname FROM pg_database WHERE datname = ANY(${names}::text[])`;
      expect(await databases()).toHaveLength(2);
      expect(pids.every(isRunning)).toBe(true);

      proc.kill(signal);
      await proc.exited;
      expect({
        children: pids.filter(isRunning),
        databases: await databases(),
        scratch: await readdir(scratch),
      }).toEqual({ children: [], databases: [], scratch: [] });
      expect(proc.exitCode).toBe(exitCode);
    } finally {
      if (proc && proc.exitCode === null && proc.signalCode === null) proc.kill("SIGKILL");
      await proc?.exited;
      for (const pid of pids.filter(isRunning)) process.kill(pid, "SIGKILL");
      for (const name of names) await admin.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await admin.close();
      await rm(root, { recursive: true, force: true });
    }
  },
  15000,
);
