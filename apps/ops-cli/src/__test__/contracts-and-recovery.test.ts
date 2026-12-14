import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createDefaultConfig,
  createDeploymentStore,
  createLocalHostExecutor,
  createOfflineBundleSource,
  createStgRuntime,
  detectHostPlatform,
  generateEd25519KeyPair,
  generateInitialSecrets,
  resolveStgPaths,
  saveConfig,
  saveSecrets,
  type HostExecutor,
} from "../index.ts";
import { configFilePath, loadConfig } from "../core/config/manager.ts";
import { stageVerifiedRelease } from "../core/release/manager.ts";
import { createDatabaseBackup } from "../core/services/db.ts";
import { defaultHealthCheck } from "../core/services/health.ts";
import { executeClusterUpdate, installCluster } from "../core/services/lifecycle.ts";
import { restoreClusterBackup } from "../core/services/maintenance.ts";
import { rollbackClusterConfig } from "../core/services/recovery.ts";
import { stopUnits } from "../core/services/systemd.ts";
import { buildSignedRelease } from "./release-fixture.ts";

describe("hardened recovery, lifecycle ordering, and operational contracts", () => {
  test("defaultHealthCheck fails closed when ledger conservation is false or missing", async () => {
    const cfg = createDefaultConfig({
      profile: "evaluation",
      mode: "data-plane",
      redisMode: "disabled",
      components: ["gateway"],
    });
    const { secrets } = generateInitialSecrets();
    const local = createLocalHostExecutor();

    const makeHost = (conservationStatus: number, conservationBody: string): HostExecutor => ({
      ...local,
      async probeHttp(url) {
        if (url.endsWith("/readyz")) {
          return { ok: true, status: 200, body: '{"ok":true}', latencyMs: 1 };
        }
        if (url.includes("/internal/v1/audit/conservation")) {
          return {
            ok: conservationStatus >= 200 && conservationStatus < 300,
            status: conservationStatus,
            body: conservationBody,
            latencyMs: 1,
          };
        }
        return { ok: false, status: 404, body: "", latencyMs: 1 };
      },
    });

    await expect(
      defaultHealthCheck(makeHost(200, '{"ok":true}'), cfg, secrets),
    ).resolves.toBeUndefined();
    await expect(
      defaultHealthCheck(makeHost(500, '{"ok":false,"diff":"100"}'), cfg, secrets),
    ).rejects.toThrow(/conservation/i);
    await expect(defaultHealthCheck(makeHost(200, "{}"), cfg, secrets)).rejects.toThrow(
      /conservation/i,
    );
  });

  test("stopUnits ignores missing units but fails on real systemctl stop errors", async () => {
    const local = createLocalHostExecutor();
    const missingHost: HostExecutor = {
      ...local,
      async exec(cmd) {
        if (cmd === "sh") return { exitCode: 0, stdout: "", stderr: "" };
        return { exitCode: 5, stdout: "", stderr: "Unit stg-worker.service not loaded." };
      },
    };
    await expect(stopUnits(missingHost, ["stg-worker.service"])).resolves.toBeUndefined();

    const failingHost: HostExecutor = {
      ...local,
      async exec(cmd) {
        if (cmd === "sh") return { exitCode: 0, stdout: "", stderr: "" };
        return { exitCode: 1, stdout: "", stderr: "Job for stg-gateway@1.service failed." };
      },
    };
    await expect(stopUnits(failingHost, ["stg-gateway@1.service"])).rejects.toThrow(
      /Failed to stop/,
    );
  });

  test("update enforces no-op short-circuit, anti-downgrade, cli_min_version, and stop-before-backup cross-schema ordering", async () => {
    const root = await mkdtemp(join(tmpdir(), "stg-order-contract-"));
    const keys = generateEd25519KeyPair();
    const paths = resolveStgPaths({
      optDir: join(root, "opt"),
      etcDir: join(root, "etc"),
      varDir: join(root, "var"),
      systemdDir: join(root, "systemd"),
      caddyConfigPath: join(root, "caddy", "Caddyfile"),
    });
    const store = createDeploymentStore(paths.varDir);
    const events: string[] = [];
    let liveGwSchema = 100;
    let liveConSchema = 50;

    const local = createLocalHostExecutor();
    const host: HostExecutor = {
      ...local,
      async exec(cmd, args, options) {
        if (cmd === "sh" && args[0] === "-c" && args[1]?.includes("command -v systemctl")) {
          return { exitCode: 0, stdout: "", stderr: "" };
        }
        if (cmd === "systemctl" && args[0] === "stop") {
          events.push("stopUnits");
          return { exitCode: 0, stdout: "", stderr: "" };
        }
        if (
          cmd === "systemctl" ||
          cmd === "caddy" ||
          cmd === "useradd" ||
          cmd === "groupadd" ||
          cmd === "chgrp"
        ) {
          return { exitCode: 0, stdout: "", stderr: "" };
        }
        if (cmd === "id" && args[0] === "-u") {
          return { exitCode: 0, stdout: "1000\n", stderr: "" };
        }
        if (cmd === "pg_dump") {
          events.push("pg_dump");
          const outIdx = args.indexOf("--file");
          if (outIdx >= 0 && args[outIdx + 1]) await writeFile(args[outIdx + 1]!, "DUMP");
          return { exitCode: 0, stdout: "", stderr: "" };
        }
        if (cmd === "psql") {
          const sql = args.find((a) => a.includes("SELECT")) ?? "";
          if (sql.includes("console_schema_migrations")) {
            return { exitCode: 0, stdout: `${liveConSchema}\n`, stderr: "" };
          }
          if (sql.includes("schema_migrations")) {
            return { exitCode: 0, stdout: `${liveGwSchema}\n`, stderr: "" };
          }
          if (sql.includes("pg_database")) return { exitCode: 0, stdout: "1\n", stderr: "" };
          return { exitCode: 0, stdout: "", stderr: "" };
        }
        if (cmd.endsWith("stg-gateway") && args[0] === "migrate") {
          events.push("gateway-migrate");
          if (events.includes("pg_dump")) liveGwSchema = 110;
          return { exitCode: 0, stdout: '{"migrated":true}', stderr: "" };
        }
        if (cmd.endsWith("stg-console-api") && args[0] === "migrate") {
          events.push("console-migrate");
          if (events.includes("pg_dump")) liveConSchema = 55;
          return { exitCode: 0, stdout: '{"migrated":true}', stderr: "" };
        }
        return local.exec(cmd, args, options);
      },
      async writeFileAtomic(path, content, mode) {
        const text = typeof content === "string" ? content : new TextDecoder().decode(content);
        if (path === paths.caddyConfigPath && text.includes("503")) {
          events.push("maintenance-on");
        }
        return local.writeFileAtomic(path, content, mode);
      },
    };

    try {
      const cfg = createDefaultConfig({
        profile: "evaluation",
        mode: "standalone",
        redisMode: "disabled",
      });
      const { secrets } = generateInitialSecrets();
      await saveConfig(host, paths.etcDir, cfg);
      await saveSecrets(paths.etcDir, secrets);

      const rel120 = await buildSignedRelease({
        root,
        version: "1.2.0",
        gatewaySchema: 100,
        consoleSchema: 50,
        keys,
      });
      const rel110 = await buildSignedRelease({
        root,
        version: "1.1.0",
        gatewaySchema: 100,
        consoleSchema: 50,
        keys,
      });
      const rel130 = await buildSignedRelease({
        root,
        version: "1.3.0",
        gatewaySchema: 110,
        consoleSchema: 55,
        keys,
      });
      const relRequiresNewCli = await buildSignedRelease({
        root,
        version: "1.4.0",
        gatewaySchema: 110,
        consoleSchema: 55,
        cliMinVersion: "9.0.0",
        keys,
      });

      const deps = {
        host,
        paths,
        store,
        trustedKeys: [{ keyId: "stg-test-key", publicKeyPem: keys.publicKeyPem }],
        cliVersion: "1.0.0",
        async healthChecker() {
          events.push("health-check");
        },
      };

      await installCluster({ deps, source: createOfflineBundleSource(rel120) });

      const noop = await executeClusterUpdate({
        deps,
        source: createOfflineBundleSource(rel120),
      });
      expect(noop.updated).toBe(false);
      expect(noop.changedComponents).toEqual([]);

      await expect(
        executeClusterUpdate({ deps, source: createOfflineBundleSource(rel110) }),
      ).rejects.toThrow(/older than installed|downgrade/i);

      await expect(
        executeClusterUpdate({ deps, source: createOfflineBundleSource(relRequiresNewCli) }),
      ).rejects.toThrow(/requires stg >=/i);

      events.length = 0;
      const upgraded = await executeClusterUpdate({
        deps,
        source: createOfflineBundleSource(rel130),
        allowSchemaMigration: true,
      });
      expect(upgraded.updated).toBe(true);
      expect(events.indexOf("maintenance-on")).toBeGreaterThanOrEqual(0);
      expect(events.indexOf("stopUnits")).toBeGreaterThan(events.indexOf("maintenance-on"));
      expect(events.indexOf("pg_dump")).toBeGreaterThan(events.indexOf("stopUnits"));
      expect(events.indexOf("gateway-migrate")).toBeGreaterThan(events.indexOf("pg_dump"));
      expect(events.indexOf("health-check")).toBeGreaterThan(events.indexOf("gateway-migrate"));
    } finally {
      store.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  test("rollbackClusterConfig reverts config.yaml on failure, restoreClusterBackup rejects schema mismatch before maintenance, and uninstall --purge-data stays clean", async () => {
    const root = await mkdtemp(join(tmpdir(), "stg-rec-contract-"));
    const keys = generateEd25519KeyPair();
    const paths = resolveStgPaths({
      optDir: join(root, "opt"),
      etcDir: join(root, "etc"),
      varDir: join(root, "var"),
      systemdDir: join(root, "systemd"),
      caddyConfigPath: join(root, "caddy", "Caddyfile"),
    });
    const local = createLocalHostExecutor();
    const stg = createStgRuntime({
      version: "1.0.0",
      paths,
      host: local,
      trustedKeys: [{ keyId: "stg-test-key", publicKeyPem: keys.publicKeyPem }],
      skipServiceManagement: true,
      skipDatabaseOperations: true,
      async healthChecker() {
        return;
      },
    });
    try {
      const cfg = createDefaultConfig({
        profile: "evaluation",
        mode: "standalone",
        redisMode: "disabled",
      });
      const { secrets } = generateInitialSecrets();
      await saveConfig(local, paths.etcDir, cfg);
      await saveSecrets(paths.etcDir, secrets);

      const rel = await buildSignedRelease({
        root,
        version: "1.2.0",
        gatewaySchema: 200,
        gatewayMinSchema: 190,
        consoleSchema: 50,
        consoleMinSchema: 45,
        keys,
      });
      await installCluster({ deps: stg.deps, source: createOfflineBundleSource(rel) });

      await stg.runtime.invoke({
        tool: "config.set",
        input: { key: "gateway.max_in_flight", value: "777" },
      });
      await stg.runtime.invoke({ tool: "config.apply", confirmed: true });
      const beforeRb = await loadConfig(paths.etcDir);
      expect(beforeRb.gateway.max_in_flight).toBe(777);

      await expect(
        rollbackClusterConfig({
          deps: {
            ...stg.deps,
            async healthChecker() {
              throw new Error("boom-on-rollback");
            },
          },
        }),
      ).rejects.toThrow();
      const afterFailedRb = await loadConfig(paths.etcDir);
      expect(afterFailedRb.gateway.max_in_flight).toBe(777);
      expect(existsSync(configFilePath(paths.etcDir))).toBe(true);

      const fakePgHost: HostExecutor = {
        ...local,
        async exec(cmd, args) {
          if (cmd === "pg_dump") {
            const idx = args.indexOf("--file");
            if (idx >= 0 && args[idx + 1]) await writeFile(args[idx + 1]!, "OLD-DUMP");
            return { exitCode: 0, stdout: "", stderr: "" };
          }
          if (cmd === "psql") return { exitCode: 0, stdout: "150\n", stderr: "" };
          return { exitCode: 0, stdout: "", stderr: "" };
        },
      };
      const oldBackup = await createDatabaseBackup({
        host: fakePgHost,
        paths,
        config: beforeRb,
        secrets,
        reason: "old-schema",
      });
      await expect(
        restoreClusterBackup({ deps: stg.deps, backupId: oldBackup.id }),
      ).rejects.toThrow(/incompatible/i);

      const cacheAsset = join(
        paths.optDir,
        "shared",
        "cache",
        "v1.2.0",
        `gateway-${detectHostPlatform()}.tar.gz`,
      );
      await writeFile(cacheAsset, "corrupted-cache-bytes");
      const restaged = await stageVerifiedRelease({
        paths,
        source: createOfflineBundleSource(rel),
        version: "1.2.0",
        flavor: "aot",
        platform: detectHostPlatform(),
        components: ["gateway"],
        trustedKeys: [{ keyId: "stg-test-key", publicKeyPem: keys.publicKeyPem }],
      });
      expect(restaged.manifest.version).toBe("1.2.0");

      const nodeUnknown = await stg.runtime.invoke({
        tool: "node.status",
        input: { name: "does-not-exist" },
      });
      expect(nodeUnknown.ok).toBe(false);

      const uninstallRes = await stg.runtime.invoke({
        tool: "uninstall",
        input: { purgeData: true },
        confirmed: true,
      });
      expect(uninstallRes.ok).toBe(true);
      expect(existsSync(stg.store.dbPath)).toBe(false);
    } finally {
      stg.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});
