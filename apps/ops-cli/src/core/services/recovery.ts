import { join } from "node:path";
import {
  computeConfigDiff,
  configFilePath,
  isHostRoot,
  loadConfigAndSecrets,
  loadHistoricalConfig,
  requireAppliedConfig,
  saveConfig,
  snapshotCurrentConfig,
  writeCompiledFiles,
} from "../config/manager.ts";
import { enabledComponentsForConfig, stgConfigSchema, type StgConfig } from "../config/schema.ts";
import { validateConfigAndSecretsCompatibility } from "../config/secrets.ts";
import { parseYaml } from "../config/yaml.ts";
import { internalError, policyError, validationError } from "../errors.ts";
import {
  activateComponentLinks,
  findLocalReleaseKey,
  loadReleaseManifestFromDisk,
  verifyInstalledReleaseIntegrity,
} from "../release/manager.ts";
import {
  checkRollbackSchemaCompatibility,
  detectHostPlatform,
  type ReleaseFlavor,
  type ReleaseManifest,
  type ServiceComponent,
} from "../release/manifest.ts";
import type { ComponentInstallState } from "../state/store.ts";
import { assertManagedCaddyfile, reloadCaddy } from "./caddy.ts";
import { queryLiveSchemaVersions } from "./db.ts";
import {
  verifyDeploymentHealth,
  type LifecycleRuntimeDeps,
  type ProgressReporter,
} from "./health.ts";
import {
  cleanupFailedStart,
  daemonReload,
  disableUnits,
  enableUnits,
  ensureSystemUsers,
  requireServiceManager,
  restartUnits,
  rollingRestartConsole,
  rollingRestartGateways,
  startUnits,
  stopUnits,
  unitsForConfig,
} from "./systemd.ts";

export async function planClusterRollback(params: {
  deps: LifecycleRuntimeDeps;
  targetVersion?: string;
  targetFlavor?: ReleaseFlavor;
}): Promise<{
  currentVersion: string;
  currentFlavor: ReleaseFlavor;
  targetVersion: string;
  targetFlavor: ReleaseFlavor;
  targetReleaseKey: string;
  targetComponents: Partial<Record<ServiceComponent, ComponentInstallState>>;
  liveGatewaySchema: number | null;
  liveConsoleSchema: number | null;
  artifactsIntact: boolean;
  missingArtifacts: string[];
  databaseCompatible: boolean;
  databaseReason?: string;
  manifest: ReleaseManifest;
}> {
  const { config, secrets } = await loadConfigAndSecrets(params.deps.paths.etcDir);
  const current = params.deps.store.getCurrentGeneration();
  if (!current) {
    throw policyError("not_installed", "No active deployment found to roll back");
  }
  await requireAppliedConfig(params.deps.paths.etcDir, config);
  const previous = params.deps.store.getPreviousGeneration();
  let targetReleaseKey: string;
  let recordedTargetComponents:
    Partial<Record<ServiceComponent, ComponentInstallState>> | undefined;
  if (params.targetVersion) {
    targetReleaseKey = await findLocalReleaseKey(
      params.deps.paths,
      params.targetVersion,
      params.targetFlavor ?? current.flavor,
    );
    const matchingGen = params.deps.store
      .listGenerations(200)
      .find((g) => g.status === "committed" && g.releaseKey === targetReleaseKey);
    recordedTargetComponents = matchingGen?.components;
  } else if (previous) {
    targetReleaseKey = previous.releaseKey;
    recordedTargetComponents = previous.components;
  } else {
    throw policyError(
      "no_previous_release",
      "No previous release generation is recorded to roll back to",
      "Specify an installed version explicitly, e.g. `stg rollback 1.1.0`",
    );
  }

  const enabled = enabledComponentsForConfig(config);
  const componentReleaseKeys: Partial<Record<ServiceComponent, string>> = {};
  for (const comp of enabled) {
    componentReleaseKeys[comp] = recordedTargetComponents?.[comp]?.releaseKey ?? targetReleaseKey;
  }

  const integrity = await verifyInstalledReleaseIntegrity({
    paths: params.deps.paths,
    releaseKey: targetReleaseKey,
    requiredComponents: enabled,
    componentReleaseKeys,
  });
  if (!integrity.manifest) {
    throw policyError(
      "release_corrupted",
      `Target release ${targetReleaseKey} metadata is missing or corrupted: ${integrity.missing.join(", ")}`,
    );
  }

  const liveSchemas = params.deps.skipDatabaseOperations
    ? { gatewaySchema: current.gatewaySchema, consoleSchema: current.consoleSchema }
    : await queryLiveSchemaVersions(params.deps.host, config, secrets);

  const ledgerCompKey =
    componentReleaseKeys.gateway ?? componentReleaseKeys.worker ?? targetReleaseKey;
  const consoleCompKey = componentReleaseKeys["console-api"] ?? targetReleaseKey;
  const ledgerManifest =
    (await loadReleaseManifestFromDisk(params.deps.paths, ledgerCompKey)) ?? integrity.manifest;
  const consoleManifest =
    (await loadReleaseManifestFromDisk(params.deps.paths, consoleCompKey)) ?? integrity.manifest;

  const gwDbCheck = checkRollbackSchemaCompatibility(
    {
      gatewaySchema: liveSchemas.gatewaySchema ?? 0,
      consoleSchema: liveSchemas.consoleSchema ?? 0,
    },
    ledgerManifest,
    {
      includeGateway: config.gateway.enabled || config.worker.enabled,
      includeConsole: false,
    },
  );
  const conDbCheck = checkRollbackSchemaCompatibility(
    {
      gatewaySchema: liveSchemas.gatewaySchema ?? 0,
      consoleSchema: liveSchemas.consoleSchema ?? 0,
    },
    consoleManifest,
    {
      includeGateway: false,
      includeConsole: config.console.enabled,
    },
  );
  const databaseCompatible = gwDbCheck.compatible && conDbCheck.compatible;
  const databaseReason = [gwDbCheck.reason, conDbCheck.reason].filter(Boolean).join("; ");

  const targetFlavor: ReleaseFlavor = targetReleaseKey.endsWith("-standard") ? "standard" : "aot";
  const targetComponents: Partial<Record<ServiceComponent, ComponentInstallState>> = {};
  for (const comp of enabled) {
    targetComponents[comp] = recordedTargetComponents?.[comp] ?? {
      version: integrity.manifest.version,
      flavor: targetFlavor,
      digest: integrity.manifest.components[comp].content_digest,
      releaseKey: targetReleaseKey,
    };
  }

  return {
    currentVersion: current.version,
    currentFlavor: current.flavor,
    targetVersion: integrity.manifest.version,
    targetFlavor,
    targetReleaseKey,
    targetComponents,
    liveGatewaySchema: liveSchemas.gatewaySchema,
    liveConsoleSchema: liveSchemas.consoleSchema,
    artifactsIntact: integrity.ok,
    missingArtifacts: integrity.missing,
    databaseCompatible,
    ...(databaseReason ? { databaseReason } : {}),
    manifest: integrity.manifest,
  };
}

async function restartReleaseServices(deps: LifecycleRuntimeDeps, config: StgConfig) {
  await rollingRestartGateways(deps.host, config);
  await restartUnits(deps.host, unitsForConfig(config, "worker"));
  await rollingRestartConsole(deps.host, config);
  if (config.proxy.enabled) await reloadCaddy(deps.host, deps.paths.caddyConfigPath);
}

export async function executeClusterRollback(params: {
  deps: LifecycleRuntimeDeps;
  targetVersion?: string;
  targetFlavor?: ReleaseFlavor;
  onProgress?: ProgressReporter;
}): Promise<{
  rolledBack: true;
  fromVersion: string;
  toVersion: string;
  toFlavor: ReleaseFlavor;
  releaseKey: string;
  generationId: number;
}> {
  return params.deps.store.withHostLock(async () => {
    const { config, secrets } = await loadConfigAndSecrets(params.deps.paths.etcDir);
    const current = params.deps.store.getCurrentGeneration();
    if (!current) {
      throw policyError("not_installed", "No active deployment found to roll back");
    }
    const priorPrevious = params.deps.store.getPreviousGeneration();
    const plan = await planClusterRollback({
      deps: params.deps,
      ...(params.targetVersion ? { targetVersion: params.targetVersion } : {}),
      ...(params.targetFlavor ? { targetFlavor: params.targetFlavor } : {}),
    });
    if (!plan.artifactsIntact) {
      throw policyError(
        "rollback_artifacts_incomplete",
        `Cannot roll back to ${plan.targetReleaseKey}: missing ${plan.missingArtifacts.join(", ")}`,
      );
    }
    if (!plan.databaseCompatible) {
      throw policyError(
        "rollback_schema_incompatible",
        plan.databaseReason ?? "Database schema is incompatible with rollback target",
        "Ledger data and applied migrations are never rolled back automatically",
      );
    }

    if (!params.deps.skipServiceManagement) await requireServiceManager(params.deps.host, config);
    const gen = params.deps.store.recordGeneration({
      version: plan.targetVersion,
      flavor: plan.targetFlavor,
      releaseKey: plan.targetReleaseKey,
      status: "staged",
      gatewaySchema: plan.liveGatewaySchema ?? current.gatewaySchema,
      consoleSchema: plan.liveConsoleSchema ?? current.consoleSchema,
      components: plan.targetComponents,
      note: `rollback from v${current.version}`,
    });

    try {
      params.onProgress?.(`Switching active symlinks to ${plan.targetReleaseKey}`, 40);
      await activateComponentLinks({
        host: params.deps.host,
        paths: params.deps.paths,
        components: plan.targetComponents,
        currentReleaseKey: plan.targetReleaseKey,
        previousReleaseKey: current.releaseKey,
      });

      if (!params.deps.skipServiceManagement) {
        params.onProgress?.("Rolling services back to target release", 75);
        await restartReleaseServices(params.deps, config);
      }

      params.onProgress?.("Verifying service health and ledger conservation", 92);
      await verifyDeploymentHealth(params.deps, config, secrets);

      params.deps.store.updateGenerationStatus(gen.id, "committed", "rollback succeeded");
      params.onProgress?.("Rollback complete", 100);
      return {
        rolledBack: true,
        fromVersion: current.version,
        toVersion: plan.targetVersion,
        toFlavor: plan.targetFlavor,
        releaseKey: plan.targetReleaseKey,
        generationId: gen.id,
      };
    } catch (error) {
      params.deps.store.updateGenerationStatus(
        gen.id,
        "failed",
        error instanceof Error ? error.message : String(error),
      );
      try {
        await activateComponentLinks({
          host: params.deps.host,
          paths: params.deps.paths,
          components: current.components,
          currentReleaseKey: current.releaseKey,
          ...(priorPrevious ? { previousReleaseKey: priorPrevious.releaseKey } : {}),
        });
        if (!params.deps.skipServiceManagement) await restartReleaseServices(params.deps, config);
      } catch (restoreError) {
        throw internalError(
          "rollback_revert_failed",
          `Rollback to v${plan.targetVersion} failed (${String(error)}). Restoration of v${current.version} was incomplete: ${String(restoreError)}`,
          error,
        );
      }
      throw internalError(
        "rollback_failed_restored",
        `Rollback to v${plan.targetVersion} failed and previous release v${current.version} was restored: ${error instanceof Error ? error.message : String(error)}`,
        error,
      );
    }
  });
}

async function applyClusterConfigUnlocked(params: {
  deps: LifecycleRuntimeDeps;
  reason?: string;
}): Promise<{
  applied: boolean;
  snapshotRevision: string | null;
  impacts: Record<"gateway" | "worker" | "console-api" | "caddy" | "monitoring", string>;
  renderedFilesChanged: string[];
}> {
  const { config, secrets } = await loadConfigAndSecrets(params.deps.paths.etcDir);
  const compatIssues = validateConfigAndSecretsCompatibility(config, secrets);
  if (compatIssues.length > 0) {
    throw validationError(
      "invalid_config_secrets",
      compatIssues.map((i) => `${i.path}: ${i.message}`).join("; "),
    );
  }
  const { diff, desired } = await computeConfigDiff({
    paths: params.deps.paths,
    desiredConfig: config,
    secrets,
    targetPlatform: params.deps.platform ?? detectHostPlatform(),
  });
  if (!diff.hasChanges) {
    return {
      applied: false,
      snapshotRevision: null,
      impacts: diff.impacts,
      renderedFilesChanged: [],
    };
  }

  const previousFiles = new Map<string, { content: string; mode: number; ownerGroup?: string }>();
  const newlyCreatedPaths: string[] = [];
  for (const file of desired.files) {
    if (await params.deps.host.exists(file.path)) {
      previousFiles.set(file.path, {
        content: await params.deps.host.readFile(file.path),
        mode: file.mode,
        ...(file.ownerGroup ? { ownerGroup: file.ownerGroup } : {}),
      });
    } else {
      newlyCreatedPaths.push(file.path);
    }
  }
  for (const removed of diff.removedFileMeta) {
    if (await params.deps.host.exists(removed.path)) {
      previousFiles.set(removed.path, {
        content: await params.deps.host.readFile(removed.path),
        mode: removed.mode,
        ...(removed.ownerGroup ? { ownerGroup: removed.ownerGroup } : {}),
      });
    }
  }
  const appliedMarkerPath = join(params.deps.paths.etcDir, "rendered", "applied-config.yaml");
  const previousAppliedMarker = (await params.deps.host.exists(appliedMarkerPath))
    ? await params.deps.host.readFile(appliedMarkerPath)
    : null;
  let rollbackConfig: StgConfig = config;
  if (previousAppliedMarker !== null) {
    try {
      rollbackConfig = stgConfigSchema.parse(parseYaml(previousAppliedMarker));
    } catch {
      rollbackConfig = config;
    }
  }

  if (config.proxy.enabled || rollbackConfig.proxy.enabled)
    await assertManagedCaddyfile(params.deps.host, params.deps.paths);
  if (!params.deps.skipServiceManagement) await requireServiceManager(params.deps.host, config);
  const snapshot = await snapshotCurrentConfig(
    params.deps.host,
    params.deps.paths.etcDir,
    params.reason ?? "config apply",
  );

  try {
    if (!params.deps.skipServiceManagement) {
      await ensureSystemUsers(params.deps.host, config);
    }
    await writeCompiledFiles({
      host: params.deps.host,
      paths: params.deps.paths,
      config,
      desired,
    });
    if (!params.deps.skipServiceManagement && diff.removedUnits.length > 0) {
      await stopUnits(params.deps.host, diff.removedUnits);
      await disableUnits(params.deps.host, diff.removedUnits);
    }
    for (const removedPath of diff.removedFiles) {
      await params.deps.host.remove(removedPath);
    }
    if (!params.deps.skipServiceManagement) {
      await daemonReload(params.deps.host);
      if (diff.addedUnits.length > 0) {
        await enableUnits(params.deps.host, diff.addedUnits);
      }
      if (diff.impacts.gateway !== "none" && config.gateway.enabled) {
        await rollingRestartGateways(params.deps.host, config);
      }
      if (diff.impacts.worker !== "none" && config.worker.enabled) {
        await restartUnits(params.deps.host, unitsForConfig(config, "worker"));
      }
      if (diff.impacts["console-api"] !== "none" && config.console.enabled) {
        await rollingRestartConsole(params.deps.host, config);
      }
      if (diff.impacts.caddy !== "none" && config.proxy.enabled) {
        await reloadCaddy(params.deps.host, params.deps.paths.caddyConfigPath);
      }
    }
    await verifyDeploymentHealth(params.deps, config, secrets);
    return {
      applied: true,
      snapshotRevision: snapshot?.revision ?? null,
      impacts: diff.impacts,
      renderedFilesChanged: [...diff.renderedFilesChanged, ...diff.removedFiles],
    };
  } catch (error) {
    const failures: string[] = [];
    function recordFailure(reason: unknown) {
      failures.push(String(reason));
    }
    const canChgrp = await isHostRoot(params.deps.host).catch((reason) => {
      recordFailure(reason);
      return false;
    });
    if (!params.deps.skipServiceManagement && diff.addedUnits.length > 0) {
      failures.push(...(await cleanupFailedStart(params.deps.host, diff.addedUnits)));
    }
    for (const [path, prev] of previousFiles.entries()) {
      await params.deps.host.writeFileAtomic(path, prev.content, prev.mode).catch(recordFailure);
      if (prev.ownerGroup && canChgrp) {
        const result = await params.deps.host
          .exec("chgrp", [prev.ownerGroup, path])
          .catch(recordFailure);
        if (result && result.exitCode !== 0)
          recordFailure(`chgrp ${path}: ${result.stderr.trim()}`);
      }
    }
    for (const createdPath of newlyCreatedPaths) {
      await params.deps.host.remove(createdPath).catch(recordFailure);
    }
    if (previousAppliedMarker !== null) {
      await params.deps.host
        .writeFileAtomic(appliedMarkerPath, previousAppliedMarker, 0o640)
        .catch(recordFailure);
    } else {
      await params.deps.host.remove(appliedMarkerPath).catch(recordFailure);
    }
    if (failures.length === 0 && !params.deps.skipServiceManagement) {
      await daemonReload(params.deps.host).catch(recordFailure);
      if (diff.removedUnits.length > 0) {
        await enableUnits(params.deps.host, diff.removedUnits).catch(recordFailure);
        await startUnits(params.deps.host, diff.removedUnits).catch(recordFailure);
      }
      if (diff.impacts.gateway !== "none" && rollbackConfig.gateway.enabled) {
        await rollingRestartGateways(params.deps.host, rollbackConfig).catch(recordFailure);
      }
      if (diff.impacts.worker !== "none" && rollbackConfig.worker.enabled) {
        await restartUnits(params.deps.host, unitsForConfig(rollbackConfig, "worker")).catch(
          recordFailure,
        );
      }
      if (diff.impacts["console-api"] !== "none" && rollbackConfig.console.enabled) {
        await rollingRestartConsole(params.deps.host, rollbackConfig).catch(recordFailure);
      }
      if (diff.impacts.caddy !== "none" && rollbackConfig.proxy.enabled) {
        await reloadCaddy(params.deps.host, params.deps.paths.caddyConfigPath).catch(recordFailure);
      }
    }
    if (failures.length > 0)
      throw internalError(
        "config_revert_failed",
        `Config apply failed (${String(error)}). Restoration was incomplete: ${failures.join("; ")}`,
        error,
      );
    throw internalError(
      "config_apply_failed_reverted",
      `Config apply failed and previous rendered files were restored: ${error instanceof Error ? error.message : String(error)}`,
      error,
    );
  }
}

export async function applyClusterConfig(params: {
  deps: LifecycleRuntimeDeps;
  reason?: string;
}): Promise<{
  applied: boolean;
  snapshotRevision: string | null;
  impacts: Record<"gateway" | "worker" | "console-api" | "caddy" | "monitoring", string>;
  renderedFilesChanged: string[];
}> {
  return params.deps.store.withHostLock(() => applyClusterConfigUnlocked(params));
}

export async function rollbackClusterConfig(params: {
  deps: LifecycleRuntimeDeps;
  revision?: string;
}): Promise<{
  rolledBackTo: string;
  applied: boolean;
}> {
  return params.deps.store.withHostLock(async () => {
    const cfgPath = configFilePath(params.deps.paths.etcDir);
    const previousRawConfig = (await params.deps.host.exists(cfgPath))
      ? await params.deps.host.readFile(cfgPath)
      : null;
    const historical = await loadHistoricalConfig(params.deps.paths.etcDir, params.revision);
    await saveConfig(params.deps.host, params.deps.paths.etcDir, historical.config);
    try {
      const res = await applyClusterConfigUnlocked({
        deps: params.deps,
        reason: `rollback to ${historical.revision}`,
      });
      return {
        rolledBackTo: historical.revision,
        applied: res.applied,
      };
    } catch (error) {
      if (previousRawConfig !== null) {
        await params.deps.host
          .writeFileAtomic(cfgPath, previousRawConfig, 0o640)
          .catch((restoreError) => {
            throw internalError(
              "config_revert_failed",
              `Config rollback failed (${String(error)}). Cannot restore ${cfgPath}: ${String(restoreError)}`,
              error,
            );
          });
      }
      throw error;
    }
  });
}
