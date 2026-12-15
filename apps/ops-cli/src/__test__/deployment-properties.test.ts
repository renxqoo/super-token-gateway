import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readlink, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createDefaultConfig,
  createDeploymentStore,
  createLocalHostExecutor,
  createOfflineBundleSource,
  createStgRuntime,
  generateEd25519KeyPair,
  generateInitialSecrets,
  resolveStgPaths,
  saveConfig,
  saveSecrets,
  type HostExecutor,
} from "../index.ts";
import { backupsRootDir, createDatabaseBackup, verifyDatabaseBackup } from "../core/services/db.ts";
import {
  executeClusterUpdate,
  installCluster,
  planClusterUpdate,
} from "../core/services/lifecycle.ts";
import { restoreClusterBackup, uninstallCluster } from "../core/services/maintenance.ts";
import {
  snapshotCurrentConfig,
  configHistoryDir,
  loadHistoricalConfig,
} from "../core/config/manager.ts";
import { executeClusterRollback, applyClusterConfig } from "../core/services/recovery.ts";
import { dashboardMenu } from "../tui/dashboard.ts";
import { buildSignedRelease } from "./release-fixture.ts";

async function deployment() {
  const root = await mkdtemp(join(tmpdir(), "stg-deploy-"));
  const paths = resolveStgPaths({
    optDir: join(root, "opt"),
    etcDir: join(root, "etc"),
    varDir: join(root, "var"),
    systemdDir: join(root, "systemd"),
    caddyConfigPath: join(root, "caddy", "Caddyfile"),
  });
  const store = createDeploymentStore(paths.varDir);
  const keys = generateEd25519KeyPair();
  const config = createDefaultConfig({ profile: "evaluation" });
  const { secrets } = generateInitialSecrets();
  const local = createLocalHostExecutor();
  const events: string[] = [];
  const active = new Set<string>();
  const enabled = new Set<string>();
  const state = { ledger: 100, console: 50, missing: "", fail: "" };
  const ok = { exitCode: 0, stdout: "", stderr: "" };
  const failed = { exitCode: 1, stdout: "", stderr: "unavailable" };
  const host: HostExecutor = {
    ...local,
    async probeHttp() {
      return { ok: true, status: 200, body: '{"ok":true}', latencyMs: 1 };
    },
    async exec(cmd, args) {
      if (cmd === "sh")
        return state.missing && args[1]?.includes("command -v " + state.missing) ? failed : ok;
      if (cmd === "su") events.push("admin-bootstrap");
      if (cmd === "psql") {
        const sql = args.find((a) => a.includes("SELECT")) ?? "";
        if (sql.includes("pg_database")) return { ...ok, stdout: "1" };
        if (sql.includes("schema_migrations"))
          return {
            ...ok,
            stdout: String(sql.includes("console_schema") ? state.console : state.ledger),
          };
        events.push("roles");
        return state.fail === "roles" ? failed : ok;
      }
      if (cmd === "pg_dump") {
        events.push(cmd);
        await writeFile(args[args.indexOf("--file") + 1]!, "dump");
      }
      if (cmd === "pg_restore") events.push(cmd);
      if (cmd === "systemctl") {
        events.push(args.slice(0, 2).join(" "));
        const unit = args[1]!;
        if (args[0] === "list-units")
          return { ...ok, stdout: "stg-reports.service loaded active running" };
        if (args[0] === "enable") for (const item of args.slice(1)) enabled.add(item);
        if (args[0] === "disable") enabled.delete(unit);
        if (args[0] === "start" && unit === "stg-console-api@1.service" && state.fail === "start")
          return failed;
        if (args[0] === "start" || args[0] === "reload") active.add(unit);
        if (args[0] === "stop" && unit !== state.missing) active.delete(unit);
        if (args[0] === "stop" && args[1] === state.missing)
          return { ...failed, stderr: "unit not loaded" };
      }
      if (args[0] === "migrate") {
        events.push("migrate");
        if (cmd.includes("v2.")) {
          if (cmd.endsWith("gateway")) state.ledger = 110;
          else state.console = 55;
        }
      }
      return ok;
    },
  };
  async function source(version: string, ledger?: number) {
    return createOfflineBundleSource(
      await buildSignedRelease({
        root,
        keys,
        version,
        gatewaySchema: ledger ?? (version.startsWith("2.") ? 110 : 100),
        consoleSchema: version.startsWith("2.") ? 55 : 50,
      }),
    );
  }
  const deps = {
    host,
    paths,
    store,
    trustedKeys: [{ keyId: "stg-test-key", publicKeyPem: keys.publicKeyPem }],
    async healthChecker() {
      if (state.fail === "health") throw new Error("health failure");
    },
  };
  async function install() {
    await saveConfig(host, paths.etcDir, config);
    await saveSecrets(paths.etcDir, secrets);
    await installCluster({ deps, source: await source("1.0.0") });
    events.length = 0;
  }
  return {
    deps,
    config,
    secrets,
    state,
    events,
    active,
    enabled,
    source,
    install,
    async [Symbol.asyncDispose]() {
      store.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}

describe("deployment invariants", () => {
  test.each([
    ["1.0.0", 100, 50],
    ["2.0.0", 100, 55],
    ["2.0.0", 110, 55],
  ] as const)(
    "planning v%s with ledger %d and console %d accounts for both live schemas",
    async (version, ledger, consoleSchema) => {
      await using d = await deployment();
      await d.install();
      const source = await d.source(version, ledger);
      for (const l of [90, 100, 110, 111])
        for (const c of [40, 50, 55, 56]) {
          d.state.ledger = l;
          d.state.console = c;
          const result = planClusterUpdate({ deps: d.deps, source });
          const label = `live ledger=${l}, console=${c}`;
          if (l > ledger || c > consoleSchema) {
            await expect(result, label).rejects.toMatchObject({ subtype: "schema_incompatible" });
          } else {
            const stable = l === 100 && c === 50 && ledger === 100 && consoleSchema === 50;
            expect(await result, label).toMatchObject({
              requiresStopWrite: !stable,
              rollbackCompatibleAfterUpdate: stable,
              requiresSchemaMigration: l !== ledger || c !== consoleSchema,
            });
          }
        }
      expect(d.events).toEqual([]);
    },
  );
  test("config history cannot recycle a revision when its decimal width grows", async () => {
    await using d = await deployment();
    const { host, paths } = d.deps;
    const dir = join(configHistoryDir(paths.etcDir), "rev-9999");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "metadata.json"), JSON.stringify({ revision: "rev-9999" }));
    for (const replicas of [1, 2, 3]) {
      d.config.gateway.replicas = replicas;
      await saveConfig(host, paths.etcDir, d.config);
      const snap = await snapshotCurrentConfig(host, paths.etcDir);
      expect(snap?.revision).toBe("rev-" + (9999 + replicas));
    }
    expect((await loadHistoricalConfig(paths.etcDir, "rev-10000")).config.gateway.replicas).toBe(1);
    expect((await loadHistoricalConfig(paths.etcDir)).config.gateway.replicas).toBe(3);
  });
  test("restoring data preserves the previous release link for the committed generation", async () => {
    await using d = await deployment();
    await d.install();
    await executeClusterUpdate({ deps: d.deps, source: await d.source("1.1.0") });
    const { host, paths } = d.deps;
    const backup = await createDatabaseBackup({
      host,
      paths,
      config: d.config,
      secrets: d.secrets,
      reason: "manual",
    });
    await restoreClusterBackup({ deps: d.deps, backupId: backup.id });
    expect(await readlink(join(paths.optDir, "previous"))).toBe("releases/v1.0.0-aot");
    expect(await readlink(join(paths.optDir, "current"))).toBe("releases/v1.1.0-aot");
  });
  test.each(["config", "release"])(
    "failed %s recovery cannot report a successful revert when restoring files fails",
    async (action) => {
      await using d = await deployment();
      await d.install();
      const { host, paths } = d.deps;
      let reverting = false;
      const deps = {
        ...d.deps,
        async healthChecker() {
          reverting = true;
          throw new Error("verification failed");
        },
        host: {
          ...host,
          async symlinkAtomic(target: string, path: string) {
            if (reverting) throw new Error("disk full");
            return host.symlinkAtomic(target, path);
          },
          async writeFileAtomic(path: string, content: string | Uint8Array, mode?: number) {
            if (reverting) throw new Error("disk full");
            return host.writeFileAtomic(path, content, mode);
          },
        },
      };
      if (action === "config") {
        d.config.gateway.replicas = 2;
        await saveConfig(host, paths.etcDir, d.config);
        await expect(applyClusterConfig({ deps })).rejects.toMatchObject({
          subtype: "config_revert_failed",
          message: expect.stringContaining("disk full"),
        });
      } else {
        await executeClusterUpdate({ deps: d.deps, source: await d.source("1.1.0") });
        await expect(executeClusterRollback({ deps })).rejects.toMatchObject({
          subtype: "rollback_revert_failed",
          message: expect.stringContaining("disk full"),
        });
      }
    },
  );

  test.each([undefined, null, "v1.0.0", "v1.0.0-rc.1"])(
    "dashboard lifecycle actions reflect installed version %s",
    (version) => {
      const actions = dashboardMenu(version).map((item) => item.action);
      expect(actions.includes("init")).toBe(version === undefined);
      expect(actions.includes("install")).toBe(version === null);
      expect(actions.includes("update")).toBe(typeof version === "string");
    },
  );
  test.each(["control-plane", "multi-node"] as const)(
    "init records the remote Gateway for %s in both preview and runtime config",
    async (mode) => {
      await using d = await deployment();
      const app = createStgRuntime({
        ...d.deps,
        host: {
          ...d.deps.host,
          async probeTcp() {
            return false;
          },
        },
      });
      try {
        const target = "https://gateway.cluster.test";
        const input = { mode, components: ["console-api"], gatewayInternalUrl: target };
        const preview = await app.runtime.invoke({ tool: "init", input, dryRun: true });
        expect(preview).toMatchObject({
          ok: true,
          data: { config: { console: { gateway_internal_url: target } } },
        });
        const result = await app.runtime.invoke({ tool: "init", input });
        expect(result.ok).toBe(true);
        const saved = await app.runtime.invoke({ tool: "config.show" });
        expect(saved).toMatchObject({
          ok: true,
          data: { config: { console: { gateway_internal_url: target } } },
        });
      } finally {
        app.close();
      }
    },
  );
  test.each(["start", "health"])(
    "initial %s failure must leave no active or enabled services before retry",
    async (failure) => {
      await using d = await deployment();
      d.state.fail = failure;
      await expect(d.install()).rejects.toThrow(
        failure === "health" ? /health failure/ : /stg-console-api/,
      );
      expect(d.events).toContain("start stg-worker.service");
      expect([...d.active]).toEqual([]);
      expect([...d.enabled]).toEqual([]);
      expect(d.deps.store.getCurrentGeneration()).toBeNull();
      d.state.fail = "";
      await d.install();
      expect(d.active.has("stg-worker.service")).toBe(true);
      expect(d.deps.store.getCurrentGeneration()?.version).toBe("1.0.0");
    },
  );
  test.each(["start", "stop", "restart"])(
    "%s cannot report success without systemctl",
    async (tool) => {
      await using d = await deployment();
      await d.install();
      d.state.missing = "systemctl";
      const app = createStgRuntime(d.deps);
      try {
        expect(
          await app.runtime.invoke({ tool, input: { service: "worker" }, confirmed: true }),
        ).toMatchObject({ ok: false, error: { subtype: "systemd_missing" } });
        expect(d.events).toEqual([]);
      } finally {
        app.close();
      }
    },
  );
  test.each([5432, 6543])(
    "local install against existing PostgreSQL on %d must not bootstrap an existing administrator",
    async (port) => {
      await using d = await deployment();
      d.config.postgres.mode = "local";
      d.config.postgres.port = port;
      d.config.postgres.sslmode = "disable";
      await saveConfig(d.deps.host, d.deps.paths.etcDir, d.config);
      await saveSecrets(d.deps.paths.etcDir, d.secrets);
      await installCluster({ deps: d.deps, source: await d.source("1.0.0") });
      expect(d.deps.store.getCurrentGeneration()?.version).toBe("1.0.0");
      expect(d.events).not.toContain("admin-bootstrap");
    },
  );
  test.each(["start", "stop", "restart"])(
    "%s cannot interrupt a locked maintenance window",
    async (tool) => {
      await using d = await deployment();
      await d.install();
      const requested = Promise.withResolvers<void>();
      const executed = Promise.withResolvers<void>();
      const { store, host } = d.deps;
      const app = createStgRuntime({
        ...d.deps,
        store: {
          ...store,
          withHostLock(operation, signal) {
            requested.resolve();
            return store.withHostLock(operation, signal);
          },
        },
        host: {
          ...host,
          async exec(cmd, args, options) {
            if (cmd === "systemctl") executed.resolve();
            return host.exec(cmd, args, options);
          },
        },
      });
      try {
        const release = Promise.withResolvers<void>();
        const acquired = Promise.withResolvers<void>();
        const held = store.withHostLock(async () => {
          acquired.resolve();
          await release.promise;
        });
        await acquired.promise;
        const operation = app.runtime.invoke({
          tool,
          confirmed: true,
          input: { service: "worker" },
        });
        const first = await Promise.race([
          requested.promise.then(() => "queued"),
          executed.promise.then(() => "executed"),
          operation.then(() => "completed"),
        ]).finally(() => release.resolve());
        await held;
        expect((await operation).ok).toBe(true);
        expect(first).toBe("queued");
        expect(d.events).toContain(tool + " stg-worker.service");
      } finally {
        app.close();
      }
    },
  );

  test.each([100, 110])(
    "migration preview includes actual stop-write window when target ledger is %i",
    async (schema) => {
      await using d = await deployment();
      await d.install();
      const plan = await planClusterUpdate({
        deps: d.deps,
        source: await d.source("2.0.0", schema),
      });
      expect(plan.requiresStopWrite).toBe(true);
    },
  );

  test.each(["front-client", "front-admin"] as const)(
    "standalone %s selection cannot silently install zero components",
    (frontend) => {
      expect(() => createDefaultConfig({ components: [frontend] })).toThrow(/console-api/i);
      expect(createDefaultConfig({ components: [frontend, "console-api"] }).console.enabled).toBe(
        true,
      );
    },
  );

  test("initial install cannot claim an existing unrelated Caddyfile", async () => {
    await using d = await deployment();
    const { host, paths } = d.deps;
    await host.writeFileAtomic(paths.caddyConfigPath, "custom site");
    await expect(d.install()).rejects.toMatchObject({ subtype: "caddy_config_unmanaged" });
    expect(await host.readFile(paths.caddyConfigPath)).toBe("custom site");
    expect(d.events).toEqual([]);
  });
  test.each(["0.9.0", "1.0.0", "2.0.0"])(
    "reinstall %s cannot replace a committed generation or bypass update checks",
    async (version) => {
      await using d = await deployment();
      await d.install();
      const before = d.deps.store.listGenerations();
      await expect(
        installCluster({ deps: d.deps, source: await d.source(version) }),
      ).rejects.toMatchObject({ subtype: "already_installed" });
      expect(d.events).toEqual([]);
      expect(d.deps.store.listGenerations()).toEqual(before);
    },
  );

  test.each(["db.status", "billing.check"])(
    "%s observes the running deployment while new config is pending",
    async (tool) => {
      await using d = await deployment();
      const originalDb = d.config.postgres.ledger_db;
      d.config.console.gateway_internal_url = "https://live.gateway.test";
      await d.install();
      d.config.postgres.ledger_db = "pending_ledger";
      d.config.console.gateway_internal_url = "https://pending.gateway.test";
      await saveConfig(d.deps.host, d.deps.paths.etcDir, d.config);
      const app = createStgRuntime({
        ...d.deps,
        host: {
          ...d.deps.host,
          async probeHttp(url) {
            return {
              ok: true,
              status: 200,
              latencyMs: 1,
              body: JSON.stringify({ ok: true, origin: new URL(url).origin }),
            };
          },
        },
      });
      try {
        const result = await app.runtime.invoke({ tool });
        expect(result).toMatchObject({
          ok: true,
          data:
            tool === "db.status"
              ? { ledgerDatabase: originalDb }
              : { origin: "https://live.gateway.test" },
        });
      } finally {
        app.close();
      }
    },
  );
  test.each(["gateway", "worker", "database"])(
    "unapplied %s changes cannot change the migration scope",
    async (field) => {
      await using d = await deployment();
      d.config.gateway.replicas = 2;
      await d.install();
      if (field === "gateway") d.config.gateway.replicas = 1;
      if (field === "worker") d.config.worker.enabled = false;
      if (field === "database") d.config.postgres.ledger_db = "other_ledger";
      await saveConfig(d.deps.host, d.deps.paths.etcDir, d.config);
      const update = { deps: d.deps, source: await d.source("2.0.0"), allowSchemaMigration: true };
      await expect(executeClusterUpdate(update)).rejects.toMatchObject({
        subtype: "config_not_applied",
      });
      await expect(planClusterUpdate(update)).rejects.toMatchObject({
        subtype: "config_not_applied",
      });
      expect(d.events).toEqual([]);
    },
  );

  test.each(["systemctl", "caddy", "stg-worker.service", "stg-gateway@1.service"])(
    "missing %s prevents backups and DDL before verified stop",
    async (missing) => {
      await using d = await deployment();
      await d.install();
      d.state.missing = missing;
      await expect(
        executeClusterUpdate({
          deps: d.deps,
          source: await d.source("2.0.0"),
          allowSchemaMigration: true,
        }),
      ).rejects.toThrow(/systemctl|Caddy|stop/);
      expect(d.events).not.toContain("pg_dump");
      expect(d.events).not.toContain("migrate");
      expect(d.deps.store.getCurrentGeneration()?.version).toBe("1.0.0");
    },
  );

  test.each(["health", "roles"])(
    "failed %s after DDL cannot revert to incompatible binaries on retry",
    async (failure) => {
      await using d = await deployment();
      await d.install();
      const update = { deps: d.deps, source: await d.source("2.0.0"), allowSchemaMigration: true };
      d.state.fail = failure;
      await expect(executeClusterUpdate(update)).rejects.toMatchObject({
        subtype: "post_migration_update_failed",
      });
      expect(d.state.ledger).toBe(110);
      d.events.length = 0;
      await expect(executeClusterUpdate(update)).rejects.toMatchObject({
        subtype: "post_migration_update_failed",
      });
      expect(await d.deps.host.readFile(d.deps.paths.caddyConfigPath)).toContain("503");
      if (failure === "health")
        expect(await readlink(join(d.deps.paths.optDir, "active", "gateway"))).toContain(
          "v2.0.0-aot",
        );
      expect(d.events).not.toContain("migrate");
      d.state.fail = "";
      d.events.length = 0;
      await expect(executeClusterUpdate(update)).resolves.toMatchObject({ updated: true });
      expect(d.events).toContain("roles");
      expect(d.events).not.toContain("pg_dump");
      expect(await d.deps.host.readFile(d.deps.paths.caddyConfigPath)).not.toContain("503");
    },
  );

  test.each(["empty", "missing", "duplicate", "swapped", "renamed", "id"])(
    "a %s backup cannot replace any database or interrupt traffic",
    async (fault) => {
      await using d = await deployment();
      await d.install();
      const { host, paths } = d.deps;
      const manifest = await createDatabaseBackup({
        host,
        paths,
        config: d.config,
        secrets: d.secrets,
        reason: "manual",
      });
      const id = manifest.id;
      expect((await verifyDatabaseBackup(paths, id)).valid).toBe(true);
      const [ledger, consoleDb] = manifest.files;
      if (fault === "empty") manifest.files = [];
      if (fault === "missing") manifest.files.pop();
      if (fault === "duplicate") manifest.files.push(ledger!);
      if (fault === "swapped")
        [ledger!.database, consoleDb!.database] = [consoleDb!.database, ledger!.database];
      if (fault === "renamed") ledger!.database = "old_ledger";
      if (fault === "id") manifest.id = "another-backup";
      await writeFile(join(backupsRootDir(paths), id, "manifest.json"), JSON.stringify(manifest));
      d.events.length = 0;
      await expect(restoreClusterBackup({ deps: d.deps, backupId: id })).rejects.toMatchObject({
        subtype: "backup_corrupted",
      });
      expect(d.events).toEqual([]);
      if (fault !== "renamed" && fault !== "swapped")
        expect((await verifyDatabaseBackup(paths, id)).valid).toBe(false);
    },
  );

  test.each(["never-installed", "disabled", "modified", "managed"])(
    "uninstall respects %s Caddy configuration ownership",
    async (mode) => {
      await using d = await deployment();
      if (mode === "disabled") d.config.proxy.enabled = false;
      if (mode !== "never-installed") await d.install();
      const { host, paths } = d.deps;
      if (mode !== "managed") await host.writeFileAtomic(paths.caddyConfigPath, "custom site");
      await uninstallCluster({ deps: d.deps });
      if (mode === "managed") expect(await host.exists(paths.caddyConfigPath)).toBe(false);
      else expect(await host.readFile(paths.caddyConfigPath)).toBe("custom site");
      expect(d.events).not.toContain("stop stg-reports.service");
      expect(d.events).not.toContain("disable stg-reports.service");
      expect(d.active.has("caddy.service")).toBe(mode === "modified");
      expect(d.enabled.has("caddy.service")).toBe(mode === "modified");
      for (const key of ["current", "previous"])
        expect(await readlink(join(paths.optDir, key)).catch(() => null)).toBeNull();
    },
  );
});
