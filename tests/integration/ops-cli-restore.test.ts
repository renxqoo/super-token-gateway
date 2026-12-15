import { expect, test } from "bun:test";
import { mkdtemp, rm, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertSchemaVersion, createDatabase, SCHEMA_VERSION } from "@gateway/ledger";
import {
  createDefaultConfig,
  createLocalHostExecutor,
  createStgRuntime,
  generateInitialSecrets,
  saveConfig,
  saveSecrets,
} from "@gateway/ops-cli";
import { withLedgerDb } from "./ledger-fixture.ts";

test("backup restore replaces partitioned ledger contents and remains repeatable across later writes", async () => {
  await withLedgerDb(async (db, dbUrl) => {
    const root = await mkdtemp(join(tmpdir(), "stg-real-restore-"));
    const url = new URL(dbUrl);
    const local = createLocalHostExecutor();
    const stg = createStgRuntime({
      paths: {
        optDir: join(root, "opt"),
        varDir: join(root, "var"),
        etcDir: join(root, "etc"),
        systemdDir: join(root, "systemd"),
        caddyConfigPath: join(root, "Caddyfile"),
      },
      host: {
        ...local,
        exec(command, args, options) {
          const tools = process.env.PG_TOOLS_DIRECTORY;
          return local.exec(command, args, {
            ...options,
            env: { ...options?.env, ...(tools ? { PATH: tools + ":" + process.env.PATH } : {}) },
          });
        },
      },
      skipServiceManagement: true,
      skipDatabaseOperations: true,
    });
    try {
      const config = createDefaultConfig({
        profile: "evaluation",
        mode: "data-plane",
        postgresHost: url.hostname,
        postgresPort: Number(url.port || 5432),
      });
      config.postgres.ledger_db = url.pathname.slice(1);
      config.postgres.sslmode = "disable";
      config.postgres.admin_user = decodeURIComponent(url.username);
      const { secrets } = generateInitialSecrets({
        postgresAdminPassword: decodeURIComponent(url.password),
      });
      await saveConfig(local, stg.paths.etcDir, config);
      await saveSecrets(stg.paths.etcDir, secrets);
      await db`CREATE TABLE public.restore_marker(id integer PRIMARY KEY)`;
      await db`INSERT INTO public.restore_marker VALUES (7)`;
      const created = await stg.runtime.invoke<{ id: string }>({
        tool: "backup.create",
        input: {},
      });
      if (!created.ok) throw new Error(created.error.message);
      const manifestFile = join(
        stg.paths.optDir,
        "shared",
        "backups",
        created.data.id,
        "manifest.json",
      );
      const original = await readFile(manifestFile, "utf8");
      const mismatch = JSON.parse(original);
      mismatch.gatewaySchema = SCHEMA_VERSION + 1;
      await writeFile(manifestFile, JSON.stringify(mismatch));
      await db`UPDATE public.restore_marker SET id=9`;
      const rejected = await stg.runtime.invoke({
        tool: "backup.restore",
        input: { backupId: created.data.id },
        confirmed: true,
      });
      expect(rejected).toMatchObject({ ok: false, error: { subtype: "backup_restore_failed" } });
      if (!rejected.ok)
        expect(rejected.error.message).toContain("Restored schema version mismatch");
      expect(
        (await db<{ id: number }[]>`SELECT id FROM public.restore_marker`).map((r) => r.id),
      ).toEqual([9]);
      await writeFile(manifestFile, original);
      await db`CREATE SCHEMA reporting`;
      await db`CREATE VIEW reporting.marker AS SELECT id FROM public.restore_marker`;
      const shared = await stg.runtime.invoke({
        tool: "backup.restore",
        input: { backupId: created.data.id },
        confirmed: true,
      });
      expect(shared).toMatchObject({
        ok: false,
        error: {
          subtype: "backup_restore_failed",
          message: expect.stringContaining("dedicated database"),
        },
      });
      expect(
        (await db<{ id: number }[]>`SELECT id FROM reporting.marker`).map((r) => r.id),
      ).toEqual([9]);
      await db`DROP VIEW reporting.marker`;
      await db`DROP SCHEMA reporting`;
      for (const value of [11, 23]) {
        const conn = createDatabase(dbUrl, 1);
        try {
          await conn`UPDATE public.restore_marker SET id=${value}`;
          const result = await stg.runtime.invoke({
            tool: "backup.restore",
            input: { backupId: created.data.id },
            confirmed: true,
          });
          if (!result.ok) throw new Error(result.error.message);
        } finally {
          await conn.close();
        }
        const restored = createDatabase(dbUrl, 1);
        try {
          expect(await assertSchemaVersion(restored)).toBe(SCHEMA_VERSION);
          expect(
            (await restored<{ id: number }[]>`SELECT id FROM public.restore_marker`).map(
              (r) => r.id,
            ),
          ).toEqual([7]);
        } finally {
          await restored.close();
        }
      }
    } finally {
      stg.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});
