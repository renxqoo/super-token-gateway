import { join } from "node:path";
import { compileDesiredState, renderCaddyfile } from "../config/compiler.ts";
import {
  loadConfigAndSecrets,
  requireAppliedConfig,
  snapshotCurrentConfig,
  writeCompiledFiles,
} from "../config/manager.ts";
import { enabledComponentsForConfig } from "../config/schema.ts";
import { validateConfigAndSecretsCompatibility } from "../config/secrets.ts";
import { internalError, policyError, validationError } from "../errors.ts";
import {
  activateComponentLinks,
  loadReleaseManifestFromDisk,
  releaseDirectoryKey,
  releaseDirectoryPath,
  stageVerifiedRelease,
} from "../release/manager.ts";
import {
  checkForwardSchemaCompatibility,
  checkManifestRuntimeCompatibility,
  compareVersions,
  detectHostPlatform,
  planComponentUpdates,
  resolveEffectiveFlavor,
  type ComponentDiffItem,
  type ReleaseFlavor,
  type ReleaseManifest,
  type ServiceComponent,
} from "../release/manifest.ts";
import type { ArtifactSource } from "../release/sources.ts";
import type { ComponentInstallState, StgPaths } from "../state/store.ts";
import { assertManagedCaddyfile, reloadCaddy, setCaddyMaintenanceMode } from "./caddy.ts";
import {
  applyDatabaseRolesAndLogins,
  createDatabaseBackup,
  ensureDatabasesExist,
  installLocalPostgresIfNeeded,
  installLocalRedisIfNeeded,
  queryLiveSchemaVersions,
  runDatabaseMigrations,
} from "./db.ts";
import {
  verifyDeploymentHealth,
  inspectReleaseManifest,
  type LifecycleRuntimeDeps,
  type ProgressReporter,
} from "./health.ts";
import {
  daemonReload,
  cleanupFailedStart,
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

export type { LifecycleRuntimeDeps, ProgressReporter };

async function readPeerContractVersion(
  paths: StgPaths,
  peerReleaseKey: string | undefined,
): Promise<number | undefined> {
  if (!peerReleaseKey) return undefined;
  const manifest = await loadReleaseManifestFromDisk(paths, peerReleaseKey);
  if (!manifest)
    throw policyError("release_corrupted", `Cannot verify the API contract for ${peerReleaseKey}`);
  return manifest.contracts.gateway_console_api_version;
}

export function requireInitialInstall(deps: LifecycleRuntimeDeps): void {
  if (deps.store.getCurrentGeneration())
    throw policyError(
      "already_installed",
      "STG is already installed",
      "Use stg update or stg rollback to switch releases",
    );
}

export type UpdatePlan = {
  currentVersion: string | null;
  currentFlavor: ReleaseFlavor | null;
  targetVersion: string;
  targetFlavor: ReleaseFlavor;
  availableFlavors: readonly ReleaseFlavor[];
  components: ComponentDiffItem[];
  totalDownloadBytes: number;
  liveGatewaySchema: number | null;
  liveConsoleSchema: number | null;
  gatewayMigrations: number;
  consoleMigrations: number;
  requiresSchemaMigration: boolean;
  requiresStopWrite: boolean;
  rollbackCompatibleAfterUpdate: boolean;
  configChangesAdded: readonly string[];
  configChangesBreaking: readonly string[];
  manifest: ReleaseManifest;
};

export async function planClusterUpdate(params: {
  deps: LifecycleRuntimeDeps;
  source: ArtifactSource;
  version?: string;
  flavor?: ReleaseFlavor;
  onlyComponent?: ServiceComponent;
}): Promise<UpdatePlan> {
  const { config, secrets } = await loadConfigAndSecrets(params.deps.paths.etcDir);
  const current = params.deps.store.getCurrentGeneration();
  if (current) await requireAppliedConfig(params.deps.paths.etcDir, config);
  const inspected = await inspectReleaseManifest({
    source: params.source,
    ...(params.version ? { version: params.version } : {}),
    includePrerelease: config.release.channel === "prerelease",
    trustedKeys: params.deps.trustedKeys,
    ...(params.deps.allowUnsigned !== undefined
      ? { allowUnsigned: params.deps.allowUnsigned }
      : {}),
  });
  const manifest = inspected.manifest;
  const platform = params.deps.platform ?? detectHostPlatform();
  const targetFlavor = resolveEffectiveFlavor(manifest, params.flavor ?? config.release.flavor);
  const enabled = enabledComponentsForConfig(config);

  if (params.onlyComponent && !enabled.includes(params.onlyComponent)) {
    throw validationError(
      "component_not_enabled",
      `Component "${params.onlyComponent}" is not enabled in config.yaml`,
    );
  }

  let peerContractVersion: number | undefined;
  if (params.onlyComponent && current) {
    if (params.onlyComponent === "gateway" && current.components["console-api"]) {
      peerContractVersion = await readPeerContractVersion(
        params.deps.paths,
        current.components["console-api"].releaseKey,
      );
    } else if (params.onlyComponent === "console-api" && current.components.gateway) {
      peerContractVersion = await readPeerContractVersion(
        params.deps.paths,
        current.components.gateway.releaseKey,
      );
    }
  }
  checkManifestRuntimeCompatibility(manifest, {
    cliVersion: params.deps.cliVersion ?? process.env.STG_CLI_VERSION ?? "0.1.0",
    configSchemaVersion: config.schema_version,
    ...(peerContractVersion !== undefined
      ? { peerGatewayConsoleApiVersion: peerContractVersion }
      : {}),
  });

  if (current && compareVersions(manifest.version, current.version) < 0) {
    throw policyError(
      "downgrade_use_rollback",
      `Target release v${manifest.version} is older than installed v${current.version}`,
      "Use `stg rollback` to revert to a previously installed compatible release",
    );
  }

  const installedDigests: Partial<Record<ServiceComponent, string>> = {};
  const installedFlavors: Partial<Record<ServiceComponent, ReleaseFlavor>> = {};
  if (current) {
    for (const [comp, state] of Object.entries(current.components) as Array<
      [ServiceComponent, ComponentInstallState | undefined]
    >) {
      if (state) {
        installedDigests[comp] = state.digest;
        installedFlavors[comp] = state.flavor;
      }
    }
  }

  const { items, totalDownloadBytes } = planComponentUpdates({
    manifest,
    platform,
    flavor: targetFlavor,
    enabledComponents: enabled,
    installedDigests,
    installedFlavors,
    ...(current ? { installedFlavor: current.flavor } : {}),
    ...(params.onlyComponent ? { onlyComponent: params.onlyComponent } : {}),
  });

  const liveSchemas = params.deps.skipDatabaseOperations
    ? {
        gatewaySchema: current?.gatewaySchema ?? manifest.schemas.gateway.version,
        consoleSchema: current?.consoleSchema ?? manifest.schemas.console.version,
      }
    : await queryLiveSchemaVersions(params.deps.host, config, secrets, {
        allowUninitialized: current === null,
      });

  const ledgerEnabled = config.gateway.enabled || config.worker.enabled;
  const currentGwSchema = liveSchemas.gatewaySchema ?? 0;
  const currentConSchema = liveSchemas.consoleSchema ?? 0;

  const includeGateway =
    !params.onlyComponent ||
    params.onlyComponent === "gateway" ||
    params.onlyComponent === "worker";
  const includeConsole = !params.onlyComponent || params.onlyComponent === "console-api";

  const schemaCompat = checkForwardSchemaCompatibility(
    { gatewaySchema: currentGwSchema, consoleSchema: currentConSchema },
    manifest,
    {
      includeGateway: ledgerEnabled && includeGateway,
      includeConsole: config.console.enabled && includeConsole,
    },
  );
  if (!schemaCompat.compatible) {
    throw policyError(
      "schema_incompatible",
      schemaCompat.reason ?? "Target release schema is incompatible with live database",
    );
  }
  if (params.onlyComponent && schemaCompat.requiresMigration) {
    throw policyError(
      "single_component_migration_blocked",
      `Single-component update for "${params.onlyComponent}" cannot run database schema migrations`,
      "Run a full `stg update` so Gateway, Worker, and Console API advance in lockstep",
    );
  }

  const schemaDrift =
    current !== null &&
    ((ledgerEnabled && currentGwSchema !== current.gatewaySchema) ||
      (config.console.enabled && currentConSchema !== current.consoleSchema));
  if (schemaDrift && params.onlyComponent) {
    throw policyError(
      "full_recovery_required",
      "Live schema differs from the committed deployment. Run a full stg update to recover",
    );
  }
  const rollbackCompatibleAfterUpdate = !schemaCompat.requiresMigration && !schemaDrift;

  return {
    currentVersion: current?.version ?? null,
    currentFlavor: current?.flavor ?? null,
    targetVersion: manifest.version,
    targetFlavor,
    availableFlavors: manifest.available_flavors,
    components: items,
    totalDownloadBytes,
    liveGatewaySchema: liveSchemas.gatewaySchema,
    liveConsoleSchema: liveSchemas.consoleSchema,
    gatewayMigrations: schemaCompat.gatewayDelta,
    consoleMigrations: schemaCompat.consoleDelta,
    requiresSchemaMigration: schemaCompat.requiresMigration,
    requiresStopWrite: schemaCompat.requiresMigration || schemaDrift,
    rollbackCompatibleAfterUpdate,
    configChangesAdded: manifest.config_changes.added,
    configChangesBreaking: manifest.config_changes.breaking,
    manifest,
  };
}

export async function installCluster(params: {
  deps: LifecycleRuntimeDeps;
  source: ArtifactSource;
  version?: string;
  flavor?: ReleaseFlavor;
  onProgress?: ProgressReporter;
}): Promise<{
  installed: true;
  version: string;
  flavor: ReleaseFlavor;
  releaseKey: string;
  components: ServiceComponent[];
  generationId: number;
}> {
  return params.deps.store.withHostLock(async () => {
    requireInitialInstall(params.deps);
    const { config, secrets: initialSecrets } = await loadConfigAndSecrets(
      params.deps.paths.etcDir,
    );
    let secrets = initialSecrets;
    const compatIssues = validateConfigAndSecretsCompatibility(config, secrets);
    if (compatIssues.length > 0) {
      throw validationError(
        "invalid_config_secrets",
        compatIssues.map((i) => `${i.path}: ${i.message}`).join("; "),
      );
    }
    if (config.proxy.enabled) await assertManagedCaddyfile(params.deps.host, params.deps.paths);
    if (!params.deps.skipServiceManagement) await requireServiceManager(params.deps.host, config);
    const enabled = enabledComponentsForConfig(config);
    const platform = params.deps.platform ?? detectHostPlatform();

    params.onProgress?.("Inspecting target release", 5);
    const inspected = await inspectReleaseManifest({
      source: params.source,
      ...(params.version ? { version: params.version } : {}),
      includePrerelease: config.release.channel === "prerelease",
      trustedKeys: params.deps.trustedKeys,
      ...(params.deps.allowUnsigned !== undefined
        ? { allowUnsigned: params.deps.allowUnsigned }
        : {}),
    });
    checkManifestRuntimeCompatibility(inspected.manifest, {
      cliVersion: params.deps.cliVersion ?? process.env.STG_CLI_VERSION ?? "0.1.0",
      configSchemaVersion: config.schema_version,
    });
    const flavor = resolveEffectiveFlavor(
      inspected.manifest,
      params.flavor ?? config.release.flavor,
    );

    const staged = await stageVerifiedRelease({
      paths: params.deps.paths,
      source: params.source,
      version: inspected.version,
      platform,
      flavor,
      components: enabled,
      trustedKeys: params.deps.trustedKeys,
      ...(params.deps.allowUnsigned !== undefined
        ? { allowUnsigned: params.deps.allowUnsigned }
        : {}),
      ...(params.onProgress ? { onStep: params.onProgress } : {}),
    });

    if (!params.deps.skipDatabaseOperations) {
      params.onProgress?.("Preparing PostgreSQL and Redis", 65);
      const pgSetup = await installLocalPostgresIfNeeded(
        params.deps.host,
        config,
        secrets,
        params.deps.paths.etcDir,
      );
      if (pgSetup.secrets) secrets = pgSetup.secrets;
      await installLocalRedisIfNeeded(params.deps.host, config);
      await ensureDatabasesExist(params.deps.host, config, secrets);
      if (config.worker.enabled && !config.gateway.enabled) {
        const live = await queryLiveSchemaVersions(params.deps.host, config, secrets, {
          allowUninitialized: true,
        });
        if (live.gatewaySchema !== staged.manifest.schemas.gateway.version) {
          throw policyError(
            "gateway_required_for_ledger_migration",
            `Worker-only node requires ledger schema ${staged.manifest.schemas.gateway.version} (live=${live.gatewaySchema ?? 0})`,
            "Initialize or migrate the ledger database from a Gateway node first",
          );
        }
      }
      params.onProgress?.("Running database migrations and least-privilege roles", 72);
      await runDatabaseMigrations({
        host: params.deps.host,
        paths: params.deps.paths,
        config,
        secrets,
        gatewayReleaseDir: join(staged.releaseDir, "gateway"),
        consoleReleaseDir: join(staged.releaseDir, "console-api"),
      });
      await applyDatabaseRolesAndLogins({
        host: params.deps.host,
        paths: params.deps.paths,
        config,
        secrets,
        gatewayReleaseDir: join(staged.releaseDir, "gateway"),
        consoleReleaseDir: join(staged.releaseDir, "console-api"),
      });
    }

    params.onProgress?.("Rendering runtime configuration and activating release", 82);
    if (!params.deps.skipServiceManagement) {
      await ensureSystemUsers(params.deps.host, config);
    }
    await activateComponentLinks({
      host: params.deps.host,
      paths: params.deps.paths,
      components: staged.installedComponents,
      currentReleaseKey: staged.releaseKey,
    });
    const desired = compileDesiredState(config, secrets, params.deps.paths, {
      targetPlatform: platform,
    });
    await snapshotCurrentConfig(
      params.deps.host,
      params.deps.paths.etcDir,
      `install v${staged.manifest.version}`,
    );
    await writeCompiledFiles({
      host: params.deps.host,
      paths: params.deps.paths,
      config,
      desired,
    });

    const gen = params.deps.store.recordGeneration({
      version: staged.manifest.version,
      flavor,
      releaseKey: staged.releaseKey,
      status: "staged",
      gatewaySchema: staged.manifest.schemas.gateway.version,
      consoleSchema: staged.manifest.schemas.console.version,
      components: staged.installedComponents,
      note: "initial install",
    });

    const units = unitsForConfig(config, "all");
    let enablingServices = false;
    try {
      if (!params.deps.skipServiceManagement) {
        params.onProgress?.("Starting services and configuring Caddy", 90);
        await daemonReload(params.deps.host);
        enablingServices = true;
        await enableUnits(params.deps.host, units);
        await startUnits(
          params.deps.host,
          units.filter((u) => u !== "caddy.service"),
        );
      }
      params.onProgress?.("Verifying service health and ledger conservation", 96);
      await verifyDeploymentHealth(params.deps, config, secrets);
      if (!params.deps.skipServiceManagement && config.proxy.enabled) {
        await reloadCaddy(params.deps.host, params.deps.paths.caddyConfigPath);
      }
      params.deps.store.updateGenerationStatus(gen.id, "committed", "install succeeded");
      params.onProgress?.("Installation complete", 100);
      return {
        installed: true,
        version: staged.manifest.version,
        flavor,
        releaseKey: staged.releaseKey,
        components: enabled,
        generationId: gen.id,
      };
    } catch (error) {
      params.deps.store.updateGenerationStatus(
        gen.id,
        "failed",
        error instanceof Error ? error.message : String(error),
      );
      if (enablingServices) {
        const failures = await cleanupFailedStart(params.deps.host, units);
        if (failures.length > 0)
          throw internalError(
            "install_cleanup_failed",
            `Installation failed (${String(error)}). Service cleanup was incomplete: ${failures.join("; ")}`,
            error,
          );
      }
      throw error;
    }
  });
}

export async function executeClusterUpdate(params: {
  deps: LifecycleRuntimeDeps;
  source: ArtifactSource;
  version?: string;
  flavor?: ReleaseFlavor;
  onlyComponent?: ServiceComponent;
  allowSchemaMigration?: boolean;
  skipBackup?: boolean;
  onProgress?: ProgressReporter;
}): Promise<{
  updated: boolean;
  alreadyUpToDate?: boolean;
  previousVersion: string | null;
  version: string;
  flavor: ReleaseFlavor;
  releaseKey: string;
  changedComponents: ServiceComponent[];
  migratedSchemas: boolean;
  backupId?: string;
  generationId: number;
}> {
  return params.deps.store.withHostLock(async () => {
    const { config, secrets } = await loadConfigAndSecrets(params.deps.paths.etcDir);
    const current = params.deps.store.getCurrentGeneration();
    if (!current) {
      throw policyError(
        "not_installed",
        "No active STG installation found",
        "Run `stg install` first for initial deployment",
      );
    }
    const priorPrevious = params.deps.store.getPreviousGeneration();

    const plan = await planClusterUpdate({
      deps: params.deps,
      source: params.source,
      ...(params.version ? { version: params.version } : {}),
      ...(params.flavor ? { flavor: params.flavor } : {}),
      ...(params.onlyComponent ? { onlyComponent: params.onlyComponent } : {}),
    });

    const changedComponents = plan.components.filter((c) => c.changed).map((c) => c.component);
    const targetReleaseKey = releaseDirectoryKey(plan.targetVersion, plan.targetFlavor);
    const recoverGateway =
      plan.liveGatewaySchema !== null && plan.liveGatewaySchema !== current.gatewaySchema;
    const recoverConsole =
      plan.liveConsoleSchema !== null && plan.liveConsoleSchema !== current.consoleSchema;
    const recovering = recoverGateway || recoverConsole;

    if (
      changedComponents.length === 0 &&
      !plan.requiresStopWrite &&
      current.releaseKey === targetReleaseKey
    ) {
      params.onProgress?.("Already up to date", 100);
      return {
        updated: false,
        alreadyUpToDate: true,
        previousVersion: current.version,
        version: current.version,
        flavor: current.flavor,
        releaseKey: current.releaseKey,
        changedComponents: [],
        migratedSchemas: false,
        generationId: current.id,
      };
    }

    if (plan.requiresSchemaMigration && !params.allowSchemaMigration) {
      throw policyError(
        "schema_migration_confirmation_required",
        `Updating to v${plan.targetVersion} requires database schema migration (gateway=${plan.gatewayMigrations}, console=${plan.consoleMigrations})${plan.requiresStopWrite ? " and a brief stop-write window" : ""}; rollback to v${current.version} will be blocked afterwards`,
        "Re-run with --allow-schema-migration --yes after reviewing the migration plan",
      );
    }

    if (
      plan.requiresSchemaMigration &&
      !params.deps.skipDatabaseOperations &&
      plan.gatewayMigrations > 0 &&
      !config.gateway.enabled
    ) {
      throw policyError(
        "gateway_required_for_ledger_migration",
        `Worker-only node cannot run ledger schema migrations for v${plan.targetVersion}`,
        "Run `stg update --allow-schema-migration --yes` on a Gateway node first",
      );
    }

    const platform = params.deps.platform ?? detectHostPlatform();
    if (!params.deps.skipServiceManagement) {
      await requireServiceManager(params.deps.host, config);
      if (config.proxy.enabled) await assertManagedCaddyfile(params.deps.host, params.deps.paths);
    }
    const staged = await stageVerifiedRelease({
      paths: params.deps.paths,
      source: params.source,
      version: plan.targetVersion,
      platform,
      flavor: plan.targetFlavor,
      components: changedComponents,
      trustedKeys: params.deps.trustedKeys,
      ...(params.deps.allowUnsigned !== undefined
        ? { allowUnsigned: params.deps.allowUnsigned }
        : {}),
      ...(params.onProgress ? { onStep: params.onProgress } : {}),
    });

    const nextComponents: Partial<Record<ServiceComponent, ComponentInstallState>> = {
      ...current.components,
      ...staged.installedComponents,
    };

    const recordedGatewaySchema =
      plan.gatewayMigrations > 0
        ? plan.manifest.schemas.gateway.version
        : (plan.liveGatewaySchema ?? current.gatewaySchema);
    const recordedConsoleSchema =
      plan.consoleMigrations > 0
        ? plan.manifest.schemas.console.version
        : (plan.liveConsoleSchema ?? current.consoleSchema);

    const gen = params.deps.store.recordGeneration({
      version: plan.targetVersion,
      flavor: plan.targetFlavor,
      releaseKey: staged.releaseKey,
      status: "staged",
      gatewaySchema: recordedGatewaySchema,
      consoleSchema: recordedConsoleSchema,
      components: nextComponents,
      note: params.onlyComponent
        ? `update ${params.onlyComponent}`
        : `update to v${plan.targetVersion}`,
    });

    let backupId: string | undefined;
    let enteredMaintenance = false;
    let startedDdl = recovering;

    try {
      if (plan.requiresStopWrite && !params.deps.skipDatabaseOperations) {
        if (!params.deps.skipServiceManagement) {
          params.onProgress?.("Entering maintenance mode and draining services", 68);
          await setCaddyMaintenanceMode(params.deps.host, config, params.deps.paths, true);
          enteredMaintenance = true;
          await stopUnits(
            params.deps.host,
            unitsForConfig(config, "all").filter((u) => u !== "caddy.service"),
            { ignoreMissing: false },
          );
        }
        if (plan.requiresSchemaMigration && !params.skipBackup) {
          params.onProgress?.("Creating consistent pre-migration database backup", 74);
          const backup = await createDatabaseBackup({
            host: params.deps.host,
            paths: params.deps.paths,
            config,
            secrets,
            reason: `pre-update-v${plan.targetVersion}`,
          });
          backupId = backup.id;
        }
        params.onProgress?.("Applying database migrations and roles", 80);
        startedDdl = true;
        const gatewayReleaseDir = nextComponents.gateway
          ? join(
              releaseDirectoryPath(params.deps.paths, nextComponents.gateway.releaseKey),
              "gateway",
            )
          : join(staged.releaseDir, "gateway");
        const consoleReleaseDir = nextComponents["console-api"]
          ? join(
              releaseDirectoryPath(params.deps.paths, nextComponents["console-api"].releaseKey),
              "console-api",
            )
          : join(staged.releaseDir, "console-api");
        await runDatabaseMigrations({
          host: params.deps.host,
          paths: params.deps.paths,
          config,
          secrets,
          gatewayReleaseDir,
          consoleReleaseDir,
          runGateway: plan.gatewayMigrations > 0,
          runConsole: plan.consoleMigrations > 0,
        });
        await applyDatabaseRolesAndLogins({
          host: params.deps.host,
          paths: params.deps.paths,
          config,
          secrets,
          gatewayReleaseDir,
          consoleReleaseDir,
          runGateway: config.gateway.enabled && (plan.gatewayMigrations > 0 || recoverGateway),
          runConsole: config.console.enabled && (plan.consoleMigrations > 0 || recoverConsole),
        });
      }

      params.onProgress?.("Activating new release symlinks", 85);
      await activateComponentLinks({
        host: params.deps.host,
        paths: params.deps.paths,
        components: nextComponents,
        currentReleaseKey: staged.releaseKey,
        previousReleaseKey: current.releaseKey,
      });

      if (!params.deps.skipServiceManagement) {
        params.onProgress?.("Restarting updated services", 90);
        if (enteredMaintenance) {
          await startUnits(
            params.deps.host,
            unitsForConfig(config, "all").filter((u) => u !== "caddy.service"),
          );
        } else {
          if (changedComponents.includes("gateway")) {
            await rollingRestartGateways(params.deps.host, config);
          }
          if (changedComponents.includes("worker")) {
            await restartUnits(params.deps.host, unitsForConfig(config, "worker"));
          }
          if (changedComponents.includes("console-api")) {
            await rollingRestartConsole(params.deps.host, config);
          }
          if (
            config.proxy.enabled &&
            (changedComponents.includes("front-admin") ||
              changedComponents.includes("front-client"))
          ) {
            await reloadCaddy(params.deps.host, params.deps.paths.caddyConfigPath);
          }
        }
      }

      params.onProgress?.("Running post-update health and conservation checks", 96);
      await verifyDeploymentHealth(params.deps, config, secrets);

      if (!params.deps.skipServiceManagement && config.proxy.enabled) {
        if (
          enteredMaintenance ||
          ((await params.deps.host.exists(params.deps.paths.caddyConfigPath)) &&
            (await params.deps.host.readFile(params.deps.paths.caddyConfigPath)) ===
              renderCaddyfile(config, params.deps.paths, true))
        ) {
          await setCaddyMaintenanceMode(params.deps.host, config, params.deps.paths, false);
          enteredMaintenance = false;
        }
      }

      params.deps.store.updateGenerationStatus(gen.id, "committed", "update succeeded");
      params.onProgress?.("Update complete", 100);
      return {
        updated: true,
        previousVersion: current.version,
        version: plan.targetVersion,
        flavor: plan.targetFlavor,
        releaseKey: staged.releaseKey,
        changedComponents,
        migratedSchemas: plan.requiresSchemaMigration,
        ...(backupId ? { backupId } : {}),
        generationId: gen.id,
      };
    } catch (error) {
      params.deps.store.updateGenerationStatus(
        gen.id,
        "failed",
        error instanceof Error ? error.message : String(error),
      );
      if (!startedDdl) {
        const revertErrors: string[] = [];
        await activateComponentLinks({
          host: params.deps.host,
          paths: params.deps.paths,
          components: current.components,
          currentReleaseKey: current.releaseKey,
          ...(priorPrevious ? { previousReleaseKey: priorPrevious.releaseKey } : {}),
        }).catch((e) => revertErrors.push(String(e)));
        if (revertErrors.length === 0 && !params.deps.skipServiceManagement) {
          if (enteredMaintenance) {
            await startUnits(
              params.deps.host,
              unitsForConfig(config, "all").filter((u) => u !== "caddy.service"),
            ).catch((e) => revertErrors.push(String(e)));
            if (revertErrors.length === 0)
              await setCaddyMaintenanceMode(
                params.deps.host,
                config,
                params.deps.paths,
                false,
              ).catch((e) => revertErrors.push(String(e)));
          } else {
            if (changedComponents.includes("gateway")) {
              await rollingRestartGateways(params.deps.host, config).catch((e) =>
                revertErrors.push(String(e)),
              );
            }
            if (changedComponents.includes("worker")) {
              await restartUnits(params.deps.host, unitsForConfig(config, "worker")).catch((e) =>
                revertErrors.push(String(e)),
              );
            }
            if (changedComponents.includes("console-api")) {
              await rollingRestartConsole(params.deps.host, config).catch((e) =>
                revertErrors.push(String(e)),
              );
            }
            if (
              config.proxy.enabled &&
              (changedComponents.includes("front-admin") ||
                changedComponents.includes("front-client"))
            ) {
              await reloadCaddy(params.deps.host, params.deps.paths.caddyConfigPath).catch((e) =>
                revertErrors.push(String(e)),
              );
            }
          }
        }
        if (revertErrors.length > 0)
          throw internalError(
            "update_revert_failed",
            `Update failed and restoration of v${current.version} was incomplete: ${revertErrors.join("; ")}`,
            error,
          );
        throw internalError(
          "update_failed_auto_reverted",
          `Update to v${plan.targetVersion} failed and was automatically reverted to v${current.version}: ${error instanceof Error ? error.message : String(error)}`,
          error,
        );
      }
      throw internalError(
        "post_migration_update_failed",
        `Update to v${plan.targetVersion} failed after database migration; ${enteredMaintenance && config.proxy.enabled ? "maintenance mode remains active" : "automatic rollback is blocked"}. ${backupId ? `Pre-migration backup: ${backupId}` : ""}`,
        error,
        "Investigate service logs with `stg logs` and patch forward, or run coordinated PITR / `stg backup restore` only with explicit acknowledgment of post-cutover transactions",
      );
    }
  });
}
