import { existsSync } from "node:fs";
import { chmod, copyFile, mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { loadConfig, loadConfigAndSecrets } from "../config/manager.ts";
import type { StgConfig } from "../config/schema.ts";
import { internalError, policyError } from "../errors.ts";
import { commandExists } from "../host/probe.ts";
import { activateComponentLinks, loadReleaseManifestFromDisk } from "../release/manager.ts";
import {
  checkRollbackSchemaCompatibility,
  detectHostPlatform,
  normalizeVersion,
  resolveCliAsset,
  resolveEffectiveFlavor,
  type ReleaseFlavor,
} from "../release/manifest.ts";
import { verifyAssetFile, verifyReleaseMetadataFiles } from "../release/signing.ts";
import type { ArtifactSource } from "../release/sources.ts";
import { setCaddyMaintenanceMode } from "./caddy.ts";
import {
  applyDatabaseRolesAndLogins,
  restoreDatabaseBackup,
  validateBackupId,
  verifyDatabaseBackup,
} from "./db.ts";
import { defaultHealthCheck, inspectReleaseManifest, type LifecycleRuntimeDeps } from "./health.ts";
import { daemonReload, disableUnits, startUnits, stopUnits, unitsForConfig } from "./systemd.ts";

export async function executeSelfUpdate(params: {
  deps: LifecycleRuntimeDeps;
  source: ArtifactSource;
  currentCliVersion: string;
  targetVersion?: string;
  flavor?: ReleaseFlavor;
  installPath?: string;
}): Promise<{
  updated: boolean;
  fromVersion: string;
  toVersion: string;
  flavor: ReleaseFlavor;
  binaryPath: string;
}> {
  const inspected = await inspectReleaseManifest({
    source: params.source,
    ...(params.targetVersion ? { version: params.targetVersion } : {}),
    trustedKeys: params.deps.trustedKeys,
    ...(params.deps.allowUnsigned !== undefined
      ? { allowUnsigned: params.deps.allowUnsigned }
      : {}),
  });
  const platform = params.deps.platform ?? detectHostPlatform();
  const flavor = resolveEffectiveFlavor(inspected.manifest, params.flavor);
  const cliAsset = resolveCliAsset(inspected.manifest, platform, flavor);
  const targetBin = params.installPath ?? join(params.deps.paths.optDir, "bin", "stg");

  if (
    !params.flavor &&
    normalizeVersion(params.currentCliVersion) === inspected.manifest.version &&
    existsSync(targetBin)
  ) {
    return {
      updated: false,
      fromVersion: params.currentCliVersion,
      toVersion: inspected.manifest.version,
      flavor,
      binaryPath: targetBin,
    };
  }

  const staging = await mkdtemp(join(tmpdir(), "stg-self-update-"));
  try {
    const meta = await params.source.fetchManifestBundle(inspected.version, staging);
    const verified = await verifyReleaseMetadataFiles({
      ...meta,
      trustedKeys: params.deps.trustedKeys,
      expectedVersion: inspected.version,
      ...(params.deps.allowUnsigned !== undefined
        ? { allowUnsigned: params.deps.allowUnsigned }
        : {}),
    });
    const downloaded = join(staging, cliAsset.asset);
    await params.source.fetchAsset(inspected.version, cliAsset, downloaded);
    await verifyAssetFile({
      filePath: downloaded,
      assetName: cliAsset.asset,
      expectedSha256: cliAsset.sha256,
      expectedBytes: cliAsset.bytes,
      checksums: verified.checksums,
    });
    await chmod(downloaded, 0o755);
    const targetDir = dirname(targetBin);
    await mkdir(targetDir, { recursive: true, mode: 0o755 });
    const installedViaToolkit = await params.deps.host.exec(downloaded, [
      "--install",
      "--dir",
      targetDir,
    ]);
    if (installedViaToolkit.exitCode !== 0 || !existsSync(targetBin)) {
      const tmpTarget = `${targetBin}.next-${process.pid}-${crypto.randomUUID().slice(0, 8)}`;
      try {
        await copyFile(downloaded, tmpTarget);
        await chmod(tmpTarget, 0o755);
        await rename(tmpTarget, targetBin);
      } catch (error) {
        await rm(tmpTarget, { force: true }).catch(() => undefined);
        throw error;
      }
    }
    return {
      updated: true,
      fromVersion: params.currentCliVersion,
      toVersion: inspected.manifest.version,
      flavor,
      binaryPath: targetBin,
    };
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

export async function restoreClusterBackup(params: {
  deps: LifecycleRuntimeDeps;
  backupId: string;
}): Promise<{ restored: true; restoredDatabases: string[] }> {
  return params.deps.store.withHostLock(async () => {
    const safeId = validateBackupId(params.backupId);
    const verified = await verifyDatabaseBackup(params.deps.paths, safeId);
    if (!verified.valid) {
      throw internalError(
        "backup_corrupted",
        `Refusing to restore corrupted backup ${safeId}: ${verified.errors.join("; ")}`,
      );
    }
    const { config, secrets } = await loadConfigAndSecrets(params.deps.paths.etcDir);
    const current = params.deps.store.getCurrentGeneration();
    if (current) {
      if (
        (config.gateway.enabled || config.worker.enabled) &&
        verified.manifest.gatewaySchema !== null
      ) {
        const ledgerReleaseKey =
          current.components.gateway?.releaseKey ??
          current.components.worker?.releaseKey ??
          current.releaseKey;
        const ledgerManifest = await loadReleaseManifestFromDisk(
          params.deps.paths,
          ledgerReleaseKey,
        );
        if (ledgerManifest) {
          const gwCompat = checkRollbackSchemaCompatibility(
            {
              gatewaySchema: verified.manifest.gatewaySchema,
              consoleSchema: current.consoleSchema,
            },
            ledgerManifest,
            { includeGateway: true, includeConsole: false },
          );
          if (!gwCompat.compatible) {
            throw policyError(
              "backup_schema_incompatible",
              `Backup ${safeId} ledger schema (${verified.manifest.gatewaySchema}) is incompatible with active release ${ledgerReleaseKey}: ${gwCompat.reason ?? ""}`,
            );
          }
        }
      }
      if (config.console.enabled && verified.manifest.consoleSchema !== null) {
        const consoleReleaseKey =
          current.components["console-api"]?.releaseKey ?? current.releaseKey;
        const consoleManifest = await loadReleaseManifestFromDisk(
          params.deps.paths,
          consoleReleaseKey,
        );
        if (consoleManifest) {
          const conCompat = checkRollbackSchemaCompatibility(
            {
              gatewaySchema: current.gatewaySchema,
              consoleSchema: verified.manifest.consoleSchema,
            },
            consoleManifest,
            { includeGateway: false, includeConsole: true },
          );
          if (!conCompat.compatible) {
            throw policyError(
              "backup_schema_incompatible",
              `Backup ${safeId} console schema (${verified.manifest.consoleSchema}) is incompatible with active release ${consoleReleaseKey}: ${conCompat.reason ?? ""}`,
            );
          }
        }
      }
    }

    if (!params.deps.skipServiceManagement) {
      await setCaddyMaintenanceMode(params.deps.host, config, params.deps.paths, true);
      await stopUnits(
        params.deps.host,
        unitsForConfig(config, "all").filter((u) => u !== "caddy.service"),
      );
    }
    const res = await restoreDatabaseBackup({
      host: params.deps.host,
      paths: params.deps.paths,
      config,
      secrets,
      backupId: safeId,
    });
    if (current) {
      await activateComponentLinks({
        host: params.deps.host,
        paths: params.deps.paths,
        components: current.components,
        currentReleaseKey: current.releaseKey,
      });
    }
    if (!params.deps.skipDatabaseOperations) {
      await applyDatabaseRolesAndLogins({
        host: params.deps.host,
        paths: params.deps.paths,
        config,
        secrets,
      });
    }
    if (!params.deps.skipServiceManagement) {
      await startUnits(
        params.deps.host,
        unitsForConfig(config, "all").filter((u) => u !== "caddy.service"),
      );
    }
    if (params.deps.healthChecker) {
      await params.deps.healthChecker(config, secrets);
    } else if (!params.deps.skipServiceManagement) {
      await defaultHealthCheck(params.deps.host, config, secrets);
    }
    if (!params.deps.skipServiceManagement) {
      await setCaddyMaintenanceMode(params.deps.host, config, params.deps.paths, false);
    }
    return { restored: true, ...res };
  });
}

export async function uninstallCluster(params: {
  deps: LifecycleRuntimeDeps;
  purgeConfig?: boolean;
  purgeData?: boolean;
}): Promise<{
  uninstalled: true;
  preservedConfig: boolean;
  preservedData: boolean;
  removedPaths: string[];
}> {
  return params.deps.store.withHostLock(async () => {
    const removedPaths: string[] = [];
    let cfg: StgConfig | null = null;
    try {
      cfg = await loadConfig(params.deps.paths.etcDir);
    } catch {
      cfg = null;
    }

    if (
      !params.deps.skipServiceManagement &&
      (await commandExists(params.deps.host, "systemctl"))
    ) {
      const unitSet = new Set<string>();
      if (cfg) {
        for (const u of unitsForConfig(cfg, "all")) {
          if (u !== "caddy.service") unitSet.add(u);
        }
      } else {
        unitSet.add("stg-gateway@1.service");
        unitSet.add("stg-worker.service");
        unitSet.add("stg-console-api@1.service");
      }
      const listed = await params.deps.host.exec("systemctl", [
        "list-units",
        "--type=service",
        "--all",
        "--plain",
        "--no-legend",
        "stg-*",
      ]);
      if (listed.exitCode === 0) {
        for (const line of listed.stdout.split(/\r?\n/)) {
          const unitName = line.trim().split(/\s+/)[0];
          if (unitName && /^stg-[a-z0-9@.-]+\.service$/.test(unitName)) {
            unitSet.add(unitName);
          }
        }
      }
      const unitList = [...unitSet];
      await stopUnits(params.deps.host, unitList);
      await disableUnits(params.deps.host, unitList);
      for (const unit of [
        "stg-gateway@.service",
        "stg-worker.service",
        "stg-console-api@.service",
      ]) {
        const unitPath = join(params.deps.paths.systemdDir, unit);
        if (await params.deps.host.exists(unitPath)) {
          await params.deps.host.remove(unitPath);
          removedPaths.push(unitPath);
        }
      }
      await daemonReload(params.deps.host);
    }

    if (await params.deps.host.exists(params.deps.paths.caddyConfigPath)) {
      await params.deps.host.remove(params.deps.paths.caddyConfigPath);
      removedPaths.push(params.deps.paths.caddyConfigPath);
      if (
        !params.deps.skipServiceManagement &&
        (await commandExists(params.deps.host, "systemctl"))
      ) {
        await params.deps.host
          .exec("systemctl", ["reload", "caddy.service"])
          .catch(() => undefined);
      }
    }

    for (const sub of ["active", "releases", "current", "previous"]) {
      const target = join(params.deps.paths.optDir, sub);
      if (await params.deps.host.exists(target)) {
        await params.deps.host.remove(target);
        removedPaths.push(target);
      }
    }

    params.deps.store.recordUninstalled("cluster uninstalled");

    if (params.purgeConfig && (await params.deps.host.exists(params.deps.paths.etcDir))) {
      await params.deps.host.remove(params.deps.paths.etcDir);
      removedPaths.push(params.deps.paths.etcDir);
    }
    if (params.purgeData) {
      const shared = join(params.deps.paths.optDir, "shared");
      if (await params.deps.host.exists(shared)) {
        await params.deps.host.remove(shared);
        removedPaths.push(shared);
      }
      params.deps.store.close();
      for (const suffix of ["", "-wal", "-shm"]) {
        const dbFile = `${params.deps.store.dbPath}${suffix}`;
        if (await params.deps.host.exists(dbFile)) {
          await params.deps.host.remove(dbFile);
          removedPaths.push(dbFile);
        }
      }
    }

    return {
      uninstalled: true,
      preservedConfig: !params.purgeConfig,
      preservedData: !params.purgeData,
      removedPaths,
    };
  });
}
