import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, readlink, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  compileDesiredState,
  createDefaultConfig,
  createDeploymentStore,
  createLocalHostExecutor,
  createOfflineBundleSource,
  detectHostPlatform,
  generateEd25519KeyPair,
  generateInitialSecrets,
  resolveStgPaths,
  saveConfig,
  saveSecrets,
  type HostExecutor,
} from "../index.ts";
import { writeCompiledFiles } from "../core/config/manager.ts";
import { createDatabaseBackup } from "../core/services/db.ts";
import { executeClusterUpdate, installCluster } from "../core/services/lifecycle.ts";
import { restoreClusterBackup } from "../core/services/maintenance.ts";
import { applyClusterConfig } from "../core/services/recovery.ts";
import { buildSignedRelease } from "./release-fixture.ts";

describe("post-DDL recovery, offline same-dir guard, worker preflight, and removed-file rollback", () => {
  test("symptom: post-DDL failure recovery re-syncs active symlinks on backup restore and clears stale 503 Caddyfile on forward patch", async () => {
    const root = await mkdtemp(join(tmpdir(), "stg-postddl-rec-"));
    const keys = generateEd25519KeyPair();
    const paths = resolveStgPaths({
      optDir: join(root, "opt"),
      etcDir: join(root, "etc"),
      varDir: join(root, "var"),
      systemdDir: join(root, "systemd"),
      caddyConfigPath: join(root, "caddy", "Caddyfile"),
    });
    const store = createDeploymentStore(paths.varDir);
    let liveGwSchema = 100;
    let liveConSchema = 50;
    let failHealth = false;
    const local = createLocalHostExecutor();
    const host: HostExecutor = {
      ...local,
      async probeHttp() {
        return { ok: true, status: 200, body: "{}", latencyMs: 1 };
      },
      async exec(cmd, args, options) {
        if (cmd === "sh" && args[0] === "-c" && args[1]?.startsWith("command -v")) {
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
        if (cmd === "id" && args[0] === "-u") return { exitCode: 0, stdout: "1000\n", stderr: "" };
        if (cmd === "pg_dump") {
          const idx = args.indexOf("--file");
          if (idx >= 0 && args[idx + 1]) await writeFile(args[idx + 1]!, "DUMP-V1");
          return { exitCode: 0, stdout: "", stderr: "" };
        }
        if (cmd === "pg_restore") {
          liveGwSchema = 100;
          liveConSchema = 50;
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
          liveGwSchema = 110;
          return { exitCode: 0, stdout: '{"migrated":true}', stderr: "" };
        }
        if (cmd.endsWith("stg-console-api") && args[0] === "migrate") {
          liveConSchema = 55;
          return { exitCode: 0, stdout: '{"migrated":true}', stderr: "" };
        }
        return local.exec(cmd, args, options);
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

      const rel100 = await buildSignedRelease({
        root,
        version: "1.0.0",
        gatewaySchema: 100,
        consoleSchema: 50,
        keys,
      });
      const rel200 = await buildSignedRelease({
        root,
        version: "2.0.0",
        gatewaySchema: 110,
        consoleSchema: 55,
        keys,
      });
      const rel201 = await buildSignedRelease({
        root,
        version: "2.0.1",
        gatewaySchema: 110,
        consoleSchema: 55,
        keys,
      });

      const deps = {
        host,
        paths,
        store,
        trustedKeys: [{ keyId: "stg-test-key", publicKeyPem: keys.publicKeyPem }],
        cliVersion: "1.0.0",
        async healthChecker() {
          if (failHealth) throw new Error("post-ddl-health-failure");
        },
      };

      await installCluster({ deps, source: createOfflineBundleSource(rel100) });
      liveGwSchema = 100;
      liveConSchema = 50;

      const backupV1 = await createDatabaseBackup({
        host,
        paths,
        config: cfg,
        secrets,
        reason: "pre-v2",
      });

      failHealth = true;
      await expect(
        executeClusterUpdate({
          deps,
          source: createOfflineBundleSource(rel200),
          allowSchemaMigration: true,
        }),
      ).rejects.toThrow(/failed after database migration/);

      expect(await readlink(join(paths.optDir, "active", "gateway"))).toContain("v2.0.0-aot");
      expect(await readFile(paths.caddyConfigPath, "utf8")).toContain("503");

      failHealth = false;
      await restoreClusterBackup({ deps, backupId: backupV1.id });
      expect(await readlink(join(paths.optDir, "active", "gateway"))).toContain("v1.0.0-aot");
      expect(await readFile(paths.caddyConfigPath, "utf8")).not.toContain("503");

      failHealth = true;
      await expect(
        executeClusterUpdate({
          deps,
          source: createOfflineBundleSource(rel200),
          allowSchemaMigration: true,
        }),
      ).rejects.toThrow(/failed after database migration/);
      expect(await readFile(paths.caddyConfigPath, "utf8")).toContain("503");

      failHealth = false;
      const patched = await executeClusterUpdate({
        deps,
        source: createOfflineBundleSource(rel201),
      });
      expect(patched.updated).toBe(true);
      expect(await readFile(paths.caddyConfigPath, "utf8")).not.toContain("503");
    } finally {
      store.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  test("symptom: offline same-dir copy, worker-only migration preflight, and internal-auth.json rollback mode/group", async () => {
    const root = await mkdtemp(join(tmpdir(), "stg-p2-fixes-"));
    const keys = generateEd25519KeyPair();
    const paths = resolveStgPaths({
      optDir: join(root, "opt"),
      etcDir: join(root, "etc"),
      varDir: join(root, "var"),
      systemdDir: join(root, "systemd"),
      caddyConfigPath: join(root, "caddy", "Caddyfile"),
    });
    const store = createDeploymentStore(paths.varDir);
    const local = createLocalHostExecutor();

    try {
      const rel = await buildSignedRelease({
        root,
        version: "1.0.0",
        gatewaySchema: 100,
        consoleSchema: 50,
        keys,
      });
      const sameDirSource = createOfflineBundleSource(rel);
      const bundle = await sameDirSource.fetchManifestBundle("1.0.0", rel);
      const manifestRaw = await readFile(bundle.manifestPath, "utf8");
      expect(manifestRaw).toContain('"version": "1.0.0"');
      const platform = detectHostPlatform();
      const gwAsset = `gateway-${platform}.tar.gz`;
      const beforeBytes = (await readFile(join(rel, gwAsset))).byteLength;
      await sameDirSource.fetchAsset(
        "1.0.0",
        { asset: gwAsset, sha256: "a".repeat(64), bytes: beforeBytes },
        join(rel, gwAsset),
      );
      expect((await readFile(join(rel, gwAsset))).byteLength).toBe(beforeBytes);

      const workerCfg = createDefaultConfig({
        profile: "evaluation",
        mode: "data-plane",
        redisMode: "disabled",
        components: ["worker"],
      });
      const { secrets } = generateInitialSecrets();
      await saveConfig(local, paths.etcDir, workerCfg);
      await saveSecrets(paths.etcDir, secrets);

      const systemctlCalls: string[] = [];
      const workerHost: HostExecutor = {
        ...local,
        async exec(cmd, args, options) {
          if (cmd === "sh" && args[0] === "-c" && args[1]?.startsWith("command -v")) {
            return { exitCode: 0, stdout: "", stderr: "" };
          }
          if (cmd === "systemctl") {
            systemctlCalls.push(args.join(" "));
            return { exitCode: 0, stdout: "", stderr: "" };
          }
          if (cmd === "psql") return { exitCode: 0, stdout: "90\n", stderr: "" };
          return local.exec(cmd, args, options);
        },
      };
      const workerDeps = {
        host: workerHost,
        paths,
        store,
        trustedKeys: [{ keyId: "stg-test-key", publicKeyPem: keys.publicKeyPem }],
        skipServiceManagement: true,
        skipDatabaseOperations: true,
        async healthChecker() {
          return;
        },
      };
      await installCluster({ deps: workerDeps, source: createOfflineBundleSource(rel) });
      const gensBefore = store.listGenerations(10).length;
      systemctlCalls.length = 0;

      const rel2 = await buildSignedRelease({
        root,
        version: "1.1.0",
        gatewaySchema: 105,
        consoleSchema: 50,
        keys,
      });
      await expect(
        executeClusterUpdate({
          deps: { ...workerDeps, skipServiceManagement: false, skipDatabaseOperations: false },
          source: createOfflineBundleSource(rel2),
          allowSchemaMigration: true,
        }),
      ).rejects.toThrow(/Worker-only node cannot run ledger schema migrations/);
      expect(store.listGenerations(10).length).toBe(gensBefore);
      expect(systemctlCalls).toEqual([]);

      const gwCfg = createDefaultConfig({
        profile: "evaluation",
        mode: "standalone",
        redisMode: "disabled",
      });
      const writes: Array<{ path: string; mode: number | undefined }> = [];
      const chgrps: Array<{ group: string; path: string }> = [];
      const rootHost: HostExecutor = {
        ...local,
        kind: "ssh",
        target: "root@10.0.0.9",
        async exec(cmd, args, options) {
          if (cmd === "id" && args[0] === "-u") return { exitCode: 0, stdout: "0\n", stderr: "" };
          if (cmd === "chgrp") {
            chgrps.push({ group: args[0] ?? "", path: args[1] ?? "" });
            return { exitCode: 0, stdout: "", stderr: "" };
          }
          return local.exec(cmd, args, options);
        },
        async writeFileAtomic(path, content, mode) {
          writes.push({ path, mode });
          return local.writeFileAtomic(path, content, mode);
        },
      };
      await saveConfig(rootHost, paths.etcDir, gwCfg);
      const initCompiled = compileDesiredState(gwCfg, secrets, paths);
      await writeCompiledFiles({ host: rootHost, paths, config: gwCfg, desired: initCompiled });
      const noGwCfg = structuredClone(gwCfg);
      noGwCfg.gateway.enabled = false;
      await saveConfig(rootHost, paths.etcDir, noGwCfg);
      writes.length = 0;
      chgrps.length = 0;

      await expect(
        applyClusterConfig({
          deps: {
            host: rootHost,
            paths,
            store,
            trustedKeys: [],
            skipServiceManagement: true,
            skipDatabaseOperations: true,
            async healthChecker() {
              throw new Error("force-revert-internal-auth");
            },
          },
        }),
      ).rejects.toThrow(/previous rendered files were restored/);

      const authRestore = writes.filter((w) => w.path.endsWith("internal-auth.json")).at(-1);
      expect(authRestore?.mode).toBe(0o640);
      expect(
        chgrps.some((c) => c.group === "stg-gateway" && c.path.endsWith("internal-auth.json")),
      ).toBe(true);
    } finally {
      store.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});
