import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readlink, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createDefaultConfig,
  createDeploymentStore,
  createLocalHostExecutor,
  createOfflineBundleSource,
  createTarGz,
  detectHostPlatform,
  formatChecksums,
  generateEd25519KeyPair,
  generateInitialSecrets,
  parseReleaseManifest,
  resolveStgPaths,
  saveConfig,
  saveSecrets,
  sha256Bytes,
  sha256File,
  signChecksums,
  type HostExecutor,
  type ReleaseFlavor,
  type ServiceComponent,
} from "../index.ts";
import {
  executeClusterUpdate,
  installCluster,
  planClusterUpdate,
  type LifecycleRuntimeDeps,
} from "../core/services/lifecycle.ts";
import { executeSelfUpdate, uninstallCluster } from "../core/services/maintenance.ts";
import { executeClusterRollback, planClusterRollback } from "../core/services/recovery.ts";
import { collectProtectedReleaseKeys } from "../tools/deploy-relay.ts";

async function buildSignedReleaseDir(params: {
  dir: string;
  version: string;
  gatewaySchema: number;
  consoleSchema: number;
  privateKeyPem: string;
  flavors?: readonly ReleaseFlavor[];
  digestTag?: string;
  componentDigestTags?: Partial<Record<ServiceComponent, string>>;
}): Promise<void> {
  const platform = detectHostPlatform();
  const flavors = params.flavors ?? (["aot", "standard"] as const);
  const tag = params.digestTag ?? params.version;
  await mkdir(params.dir, { recursive: true });

  const checksumEntries: Array<{ filename: string; sha256: string }> = [];
  const gwAssets: Partial<Record<ReleaseFlavor, { asset: string; sha256: string; bytes: number }>> =
    {};
  const workerAssets: Partial<
    Record<ReleaseFlavor, { asset: string; sha256: string; bytes: number }>
  > = {};
  const conAssets: Partial<
    Record<ReleaseFlavor, { asset: string; sha256: string; bytes: number }>
  > = {};
  const cliAssets: Partial<
    Record<ReleaseFlavor, { asset: string; sha256: string; bytes: number }>
  > = {};

  const stageRoot = await mkdtemp(join(tmpdir(), "stg-fixture-pkg-"));
  try {
    for (const flavor of flavors) {
      const suffix = flavor === "aot" ? "" : `-${flavor}`;
      const gwDir = join(stageRoot, `gw-${flavor}`);
      await mkdir(join(gwDir, "bin"), { recursive: true });
      await mkdir(join(gwDir, "native"), { recursive: true });
      await writeFile(
        join(gwDir, "bin", "stg-gateway"),
        `#!/bin/sh\necho gateway-${params.version}-${flavor}\n`,
      );
      await chmod(join(gwDir, "bin", "stg-gateway"), 0o755);
      await writeFile(join(gwDir, "native", "libstg_plugin_wasmtime.so"), `wasm-${tag}`);
      await writeFile(join(gwDir, "roles.sql"), "SELECT 1;\n");
      const gwName = `gateway-${platform}${suffix}.tar.gz`;
      const gwPack = await createTarGz(gwDir, join(params.dir, gwName));
      gwAssets[flavor] = { asset: gwName, ...gwPack };
      checksumEntries.push({ filename: gwName, sha256: gwPack.sha256 });

      const wDir = join(stageRoot, `w-${flavor}`);
      await mkdir(join(wDir, "bin"), { recursive: true });
      await writeFile(
        join(wDir, "bin", "stg-worker"),
        `#!/bin/sh\necho worker-${params.version}-${flavor}\n`,
      );
      await chmod(join(wDir, "bin", "stg-worker"), 0o755);
      const wName = `worker-${platform}${suffix}.tar.gz`;
      const wPack = await createTarGz(wDir, join(params.dir, wName));
      workerAssets[flavor] = { asset: wName, ...wPack };
      checksumEntries.push({ filename: wName, sha256: wPack.sha256 });

      const cDir = join(stageRoot, `c-${flavor}`);
      await mkdir(join(cDir, "bin"), { recursive: true });
      await writeFile(
        join(cDir, "bin", "stg-console-api"),
        `#!/bin/sh\necho console-${params.version}-${flavor}\n`,
      );
      await chmod(join(cDir, "bin", "stg-console-api"), 0o755);
      await writeFile(join(cDir, "console-roles.sql"), "SELECT 1;\n");
      const cName = `console-api-${platform}${suffix}.tar.gz`;
      const cPack = await createTarGz(cDir, join(params.dir, cName));
      conAssets[flavor] = { asset: cName, ...cPack };
      checksumEntries.push({ filename: cName, sha256: cPack.sha256 });

      const cliName = `stg-${platform}${suffix}`;
      const cliPath = join(params.dir, cliName);
      await writeFile(cliPath, `#!/bin/sh\necho stg/${params.version}-${flavor}\n`);
      await chmod(cliPath, 0o755);
      const cliStat = await sha256File(cliPath);
      cliAssets[flavor] = { asset: cliName, ...cliStat };
      checksumEntries.push({ filename: cliName, sha256: cliStat.sha256 });
    }

    const adminDir = join(stageRoot, "front-admin");
    await mkdir(adminDir, { recursive: true });
    await writeFile(join(adminDir, "index.html"), `<html>admin-${tag}</html>`);
    const adminPack = await createTarGz(adminDir, join(params.dir, "front-admin.tar.gz"));
    checksumEntries.push({ filename: "front-admin.tar.gz", sha256: adminPack.sha256 });

    const clientDir = join(stageRoot, "front-client");
    await mkdir(clientDir, { recursive: true });
    await writeFile(join(clientDir, "index.html"), `<html>client-${tag}</html>`);
    const clientPack = await createTarGz(clientDir, join(params.dir, "front-client.tar.gz"));
    checksumEntries.push({ filename: "front-client.tar.gz", sha256: clientPack.sha256 });

    const manifest = parseReleaseManifest({
      manifest_version: 1,
      version: params.version,
      channel: "stable",
      published_at: new Date().toISOString(),
      git_commit: "2a645d21",
      bun_version: "1.5.0",
      default_flavor: "aot",
      available_flavors: [...flavors],
      cli_min_version: "0.1.0",
      config_schema_version: 1,
      schemas: {
        gateway: {
          version: params.gatewaySchema,
          min_compatible_app_schema: params.gatewaySchema,
          requires_stop_write: true,
          migrations_since_previous: [],
        },
        console: {
          version: params.consoleSchema,
          min_compatible_app_schema: params.consoleSchema,
          requires_stop_write: false,
          migrations_since_previous: [],
        },
      },
      contracts: { gateway_console_api_version: 1 },
      components: {
        gateway: {
          content_digest: `sha256:${sha256Bytes(`gw-${params.componentDigestTags?.gateway ?? tag}`)}`,
          changelog: `Gateway ${params.version}`,
          platforms: { [platform]: gwAssets },
        },
        worker: {
          content_digest: `sha256:${sha256Bytes(`worker-${params.componentDigestTags?.worker ?? tag}`)}`,
          changelog: `Worker ${params.version}`,
          platforms: { [platform]: workerAssets },
        },
        "console-api": {
          content_digest: `sha256:${sha256Bytes(`console-${params.componentDigestTags?.["console-api"] ?? tag}`)}`,
          changelog: `Console ${params.version}`,
          platforms: { [platform]: conAssets },
        },
        "front-admin": {
          content_digest: `sha256:${sha256Bytes(`admin-${params.componentDigestTags?.["front-admin"] ?? tag}`)}`,
          changelog: `Admin ${params.version}`,
          asset: "front-admin.tar.gz",
          ...adminPack,
        },
        "front-client": {
          content_digest: `sha256:${sha256Bytes(`client-${params.componentDigestTags?.["front-client"] ?? tag}`)}`,
          changelog: `Client ${params.version}`,
          asset: "front-client.tar.gz",
          ...clientPack,
        },
        cli: {
          platforms: { [platform]: cliAssets },
        },
      },
      config_changes: { added: [], deprecated: [], breaking: [] },
      signing: { algorithm: "ed25519", key_id: "stg-test-key" },
    });

    const manifestText = `${JSON.stringify(manifest, null, 2)}\n`;
    await writeFile(join(params.dir, "manifest.json"), manifestText);
    checksumEntries.push({ filename: "manifest.json", sha256: sha256Bytes(manifestText) });

    const checksumsText = formatChecksums(checksumEntries);
    await writeFile(join(params.dir, "checksums.txt"), checksumsText);
    await writeFile(
      join(params.dir, "checksums.sig"),
      signChecksums(checksumsText, params.privateKeyPem, "stg-test-key"),
    );
  } finally {
    await rm(stageRoot, { recursive: true, force: true });
  }
}

describe("lifecycle install, rolling update, flavor switch, rollback, and financial safety", () => {
  test("executes full install -> same-schema update -> auto-revert on health failure -> flavor switch -> cross-schema migration -> rollback block -> uninstall", async () => {
    const root = await mkdtemp(join(tmpdir(), "stg-lifecycle-test-"));
    const store = createDeploymentStore(join(root, "var"));
    try {
      const keys = generateEd25519KeyPair();
      const paths = resolveStgPaths({
        optDir: join(root, "opt"),
        etcDir: join(root, "etc"),
        varDir: join(root, "var"),
        systemdDir: join(root, "systemd"),
        caddyConfigPath: join(root, "caddy", "Caddyfile"),
      });
      const host = createLocalHostExecutor();
      const cfg = createDefaultConfig({ profile: "production", mode: "standalone" });
      const { secrets } = generateInitialSecrets();
      await saveConfig(host, paths.etcDir, cfg);
      await saveSecrets(paths.etcDir, secrets);

      const rel100 = join(root, "bundles", "v1.0.0");
      const rel110 = join(root, "bundles", "v1.1.0");
      const rel200 = join(root, "bundles", "v2.0.0");
      await buildSignedReleaseDir({
        dir: rel100,
        version: "1.0.0",
        gatewaySchema: 2026121410,
        consoleSchema: 2026121401,
        privateKeyPem: keys.privateKeyPem,
      });
      await buildSignedReleaseDir({
        dir: rel110,
        version: "1.1.0",
        gatewaySchema: 2026121410,
        consoleSchema: 2026121401,
        privateKeyPem: keys.privateKeyPem,
      });
      await buildSignedReleaseDir({
        dir: rel200,
        version: "2.0.0",
        gatewaySchema: 2026121501,
        consoleSchema: 2026121401,
        privateKeyPem: keys.privateKeyPem,
      });

      let failHealth = false;
      const deps: LifecycleRuntimeDeps = {
        host,
        paths,
        store,
        trustedKeys: [{ keyId: "stg-test-key", publicKeyPem: keys.publicKeyPem }],
        skipServiceManagement: true,
        skipDatabaseOperations: true,
        async healthChecker() {
          if (failHealth) throw new Error("Simulated /readyz failure");
        },
      };

      const installed = await installCluster({
        deps,
        source: createOfflineBundleSource(rel100),
      });
      expect(installed.version).toBe("1.0.0");
      expect(installed.flavor).toBe("aot");
      expect(await readlink(join(paths.optDir, "current"))).toBe("releases/v1.0.0-aot");
      expect(existsSync(join(paths.etcDir, "rendered", "gateway-1.env"))).toBe(true);

      failHealth = true;
      await expect(
        executeClusterUpdate({
          deps,
          source: createOfflineBundleSource(rel110),
        }),
      ).rejects.toThrow(/automatically reverted to v1\.0\.0/);
      expect(await readlink(join(paths.optDir, "current"))).toBe("releases/v1.0.0-aot");
      expect(store.getCurrentGeneration()?.version).toBe("1.0.0");

      failHealth = false;
      const updated = await executeClusterUpdate({
        deps,
        source: createOfflineBundleSource(rel110),
      });
      expect(updated.version).toBe("1.1.0");
      expect(updated.flavor).toBe("aot");
      expect(await readlink(join(paths.optDir, "current"))).toBe("releases/v1.1.0-aot");
      expect(await readlink(join(paths.optDir, "previous"))).toBe("releases/v1.0.0-aot");

      const switched = await executeClusterUpdate({
        deps,
        source: createOfflineBundleSource(rel110),
        flavor: "standard",
      });
      expect(switched.flavor).toBe("standard");
      expect(await readlink(join(paths.optDir, "current"))).toBe("releases/v1.1.0-standard");

      const rolledBack = await executeClusterRollback({ deps });
      expect(rolledBack.toVersion).toBe("1.1.0");
      expect(rolledBack.toFlavor).toBe("aot");
      expect(await readlink(join(paths.optDir, "current"))).toBe("releases/v1.1.0-aot");

      await expect(
        executeClusterUpdate({
          deps,
          source: createOfflineBundleSource(rel200),
        }),
      ).rejects.toThrow(/schema migration/);

      await expect(
        executeClusterUpdate({
          deps,
          source: createOfflineBundleSource(rel200),
          onlyComponent: "gateway",
          allowSchemaMigration: true,
        }),
      ).rejects.toThrow(/Single-component update/);

      const migrated = await executeClusterUpdate({
        deps,
        source: createOfflineBundleSource(rel200),
        allowSchemaMigration: true,
      });
      expect(migrated.version).toBe("2.0.0");
      expect(migrated.migratedSchemas).toBe(true);

      await expect(executeClusterRollback({ deps })).rejects.toThrow(/incompatible/);

      const selfRes = await executeSelfUpdate({
        deps,
        source: createOfflineBundleSource(rel200),
        currentCliVersion: "1.0.0",
      });
      expect(selfRes.updated).toBe(true);
      expect(existsSync(join(paths.optDir, "bin", "stg"))).toBe(true);

      const uninstalled = await uninstallCluster({ deps });
      expect(uninstalled.preservedConfig).toBe(true);
      expect(uninstalled.preservedData).toBe(true);
      expect(existsSync(join(paths.etcDir, "config.yaml"))).toBe(true);
      expect(existsSync(join(paths.optDir, "current"))).toBe(false);
    } finally {
      store.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  test("symptom: post-migration health failure clears Caddy maintenance mode prematurely", async () => {
    const root = await mkdtemp(join(tmpdir(), "stg-maint-test-"));
    const store = createDeploymentStore(join(root, "var"));
    try {
      const keys = generateEd25519KeyPair();
      const paths = resolveStgPaths({
        optDir: join(root, "opt"),
        etcDir: join(root, "etc"),
        varDir: join(root, "var"),
        systemdDir: join(root, "systemd"),
        caddyConfigPath: join(root, "caddy", "Caddyfile"),
      });
      const local = createLocalHostExecutor();
      const fakeHost: HostExecutor = {
        ...local,
        async exec(command, args, options) {
          if (
            command === "systemctl" ||
            command === "caddy" ||
            command === "psql" ||
            command === "pg_dump" ||
            command === "useradd" ||
            command === "groupadd" ||
            command === "id" ||
            command === "chgrp"
          ) {
            if (command === "psql" && args.includes("-tAc")) {
              return { exitCode: 0, stdout: "2026121410\n", stderr: "" };
            }
            return { exitCode: 0, stdout: "ok\n", stderr: "" };
          }
          if (command === "sh" && args[0] === "-c" && args[1]?.startsWith("command -v")) {
            return { exitCode: 0, stdout: "/usr/bin/fake\n", stderr: "" };
          }
          if (command.endsWith("stg-gateway") || command.endsWith("stg-console-api")) {
            return { exitCode: 0, stdout: '{"migrated":true}\n', stderr: "" };
          }
          return local.exec(command, args, options);
        },
      };

      const cfg = createDefaultConfig({ profile: "production", mode: "standalone" });
      const { secrets } = generateInitialSecrets();
      await saveConfig(fakeHost, paths.etcDir, cfg);
      await saveSecrets(paths.etcDir, secrets);

      const rel100 = join(root, "bundles", "v1.0.0");
      const rel200 = join(root, "bundles", "v2.0.0");
      await buildSignedReleaseDir({
        dir: rel100,
        version: "1.0.0",
        gatewaySchema: 2026121410,
        consoleSchema: 2026121410,
        privateKeyPem: keys.privateKeyPem,
      });
      await buildSignedReleaseDir({
        dir: rel200,
        version: "2.0.0",
        gatewaySchema: 2026121501,
        consoleSchema: 2026121410,
        privateKeyPem: keys.privateKeyPem,
      });

      const baseDeps: LifecycleRuntimeDeps = {
        host: fakeHost,
        paths,
        store,
        trustedKeys: [{ keyId: "stg-test-key", publicKeyPem: keys.publicKeyPem }],
        skipServiceManagement: false,
        skipDatabaseOperations: false,
        async healthChecker() {
          return;
        },
      };
      await installCluster({ deps: baseDeps, source: createOfflineBundleSource(rel100) });

      await expect(
        executeClusterUpdate({
          deps: {
            ...baseDeps,
            async healthChecker() {
              throw new Error("Simulated ledger conservation mismatch");
            },
          },
          source: createOfflineBundleSource(rel200),
          allowSchemaMigration: true,
          skipBackup: true,
        }),
      ).rejects.toThrow(/maintenance mode remains active/);

      const activeCaddyfile = await Bun.file(paths.caddyConfigPath).text();
      expect(activeCaddyfile).toContain("Gateway maintenance in progress");
      expect(activeCaddyfile).toContain("503");
    } finally {
      store.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  test("symptom: incremental update breaks rollback integrity, cleanup deletes previous component releaseKey, and failed rollback leaves staged generation", async () => {
    const root = await mkdtemp(join(tmpdir(), "stg-inc-rb-"));
    const store = createDeploymentStore(join(root, "var"));
    try {
      const keys = generateEd25519KeyPair();
      const paths = resolveStgPaths({
        optDir: join(root, "opt"),
        etcDir: join(root, "etc"),
        varDir: join(root, "var"),
        systemdDir: join(root, "systemd"),
        caddyConfigPath: join(root, "caddy", "Caddyfile"),
      });
      const host = createLocalHostExecutor();
      const cfg = createDefaultConfig({ profile: "production", mode: "standalone" });
      const { secrets } = generateInitialSecrets();
      await saveConfig(host, paths.etcDir, cfg);
      await saveSecrets(paths.etcDir, secrets);

      const rel100 = join(root, "bundles", "v1.0.0");
      const rel110 = join(root, "bundles", "v1.1.0");
      const rel120 = join(root, "bundles", "v1.2.0");
      await buildSignedReleaseDir({
        dir: rel100,
        version: "1.0.0",
        gatewaySchema: 2026121410,
        consoleSchema: 2026121401,
        privateKeyPem: keys.privateKeyPem,
        digestTag: "base",
      });
      await buildSignedReleaseDir({
        dir: rel110,
        version: "1.1.0",
        gatewaySchema: 2026121410,
        consoleSchema: 2026121401,
        privateKeyPem: keys.privateKeyPem,
        digestTag: "base",
        componentDigestTags: { "front-admin": "admin-v1.1" },
      });
      await buildSignedReleaseDir({
        dir: rel120,
        version: "1.2.0",
        gatewaySchema: 2026121410,
        consoleSchema: 2026121401,
        privateKeyPem: keys.privateKeyPem,
        digestTag: "base",
        componentDigestTags: { "front-admin": "admin-v1.1", gateway: "gw-v1.2" },
      });

      let failHealth = false;
      const deps: LifecycleRuntimeDeps = {
        host,
        paths,
        store,
        trustedKeys: [{ keyId: "stg-test-key", publicKeyPem: keys.publicKeyPem }],
        skipServiceManagement: true,
        skipDatabaseOperations: true,
        async healthChecker() {
          if (failHealth) throw new Error("Simulated rollback health failure");
        },
      };

      await installCluster({ deps, source: createOfflineBundleSource(rel100) });
      await executeClusterUpdate({ deps, source: createOfflineBundleSource(rel110) });
      await executeClusterUpdate({ deps, source: createOfflineBundleSource(rel120) });

      expect(existsSync(join(paths.optDir, "releases", "v1.1.0-aot", "gateway"))).toBe(false);
      const protectedKeys = collectProtectedReleaseKeys(store);
      expect(protectedKeys.has("v1.0.0-aot")).toBe(true);
      expect(protectedKeys.has("v1.1.0-aot")).toBe(true);
      expect(protectedKeys.has("v1.2.0-aot")).toBe(true);

      failHealth = true;
      await expect(executeClusterRollback({ deps })).rejects.toThrow(
        /previous release v1\.2\.0 was restored/,
      );
      expect(store.listGenerations(1)[0]?.status).toBe("failed");
      expect(await readlink(join(paths.optDir, "current"))).toBe("releases/v1.2.0-aot");

      failHealth = false;
      const rolled = await executeClusterRollback({ deps });
      expect(rolled.toVersion).toBe("1.1.0");
      expect(await readlink(join(paths.optDir, "active", "front-admin"))).toBe(
        join("..", "releases", "v1.1.0-aot", "front-admin"),
      );
      expect(await readlink(join(paths.optDir, "active", "gateway"))).toBe(
        join("..", "releases", "v1.0.0-aot", "gateway"),
      );
      const rel130 = join(root, "bundles", "v1.3.0");
      await buildSignedReleaseDir({
        dir: rel130,
        version: "1.3.0",
        gatewaySchema: 2026121410,
        consoleSchema: 2026121401,
        privateKeyPem: keys.privateKeyPem,
        digestTag: "base",
        componentDigestTags: { "front-admin": "admin-v1.1" },
      });
      const before = store.getCurrentGeneration()!.components;
      const metadataOnly = await executeClusterUpdate({
        deps,
        source: createOfflineBundleSource(rel130),
      });
      expect(metadataOnly).toMatchObject({ version: "1.3.0", changedComponents: [] });
      expect(store.getCurrentGeneration()!.components).toEqual(before);
      for (const [component, record] of Object.entries(before)) {
        expect(await readlink(join(paths.optDir, "active", component))).toBe(
          join("..", "releases", record.releaseKey, component),
        );
      }
    } finally {
      store.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  test("symptom: worker-only node bypasses ledger schema gates and psql failure silently falls back to stale SQLite", async () => {
    const root = await mkdtemp(join(tmpdir(), "stg-worker-schema-"));
    const store = createDeploymentStore(join(root, "var"));
    try {
      const keys = generateEd25519KeyPair();
      const paths = resolveStgPaths({
        optDir: join(root, "opt"),
        etcDir: join(root, "etc"),
        varDir: join(root, "var"),
        systemdDir: join(root, "systemd"),
        caddyConfigPath: join(root, "caddy", "Caddyfile"),
      });
      const local = createLocalHostExecutor();
      const cfg = createDefaultConfig({
        profile: "production",
        mode: "data-plane",
        components: ["worker"],
      });
      const { secrets } = generateInitialSecrets();
      await saveConfig(local, paths.etcDir, cfg);
      await saveSecrets(paths.etcDir, secrets);

      const rel100 = join(root, "bundles", "v1.0.0");
      const rel200 = join(root, "bundles", "v2.0.0");
      await buildSignedReleaseDir({
        dir: rel100,
        version: "1.0.0",
        gatewaySchema: 2026121410,
        consoleSchema: 2026121401,
        privateKeyPem: keys.privateKeyPem,
      });
      await buildSignedReleaseDir({
        dir: rel200,
        version: "2.0.0",
        gatewaySchema: 2026121501,
        consoleSchema: 2026121401,
        privateKeyPem: keys.privateKeyPem,
      });

      const baseDeps: LifecycleRuntimeDeps = {
        host: local,
        paths,
        store,
        trustedKeys: [{ keyId: "stg-test-key", publicKeyPem: keys.publicKeyPem }],
        skipServiceManagement: true,
        skipDatabaseOperations: true,
      };
      await installCluster({ deps: baseDeps, source: createOfflineBundleSource(rel100) });

      const workerPlan = await planClusterUpdate({
        deps: baseDeps,
        source: createOfflineBundleSource(rel200),
      });
      expect(workerPlan.requiresSchemaMigration).toBe(true);
      expect(workerPlan.gatewayMigrations).toBeGreaterThan(0);

      await executeClusterUpdate({
        deps: baseDeps,
        source: createOfflineBundleSource(rel200),
        allowSchemaMigration: true,
      });
      const rbPlan = await planClusterRollback({ deps: baseDeps });
      expect(rbPlan.databaseCompatible).toBe(false);

      const brokenPsqlHost: HostExecutor = {
        ...local,
        async exec(command, args, options) {
          if (command === "sh" && args[0] === "-c" && args[1]?.startsWith("command -v")) {
            return { exitCode: 0, stdout: "/usr/bin/psql\n", stderr: "" };
          }
          if (command === "psql") {
            return { exitCode: 2, stdout: "", stderr: "connection refused" };
          }
          return local.exec(command, args, options);
        },
      };

      await expect(
        planClusterRollback({
          deps: {
            ...baseDeps,
            host: brokenPsqlHost,
            skipDatabaseOperations: false,
          },
        }),
      ).rejects.toThrow(/Failed to query live ledger schema version/);
    } finally {
      store.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});
