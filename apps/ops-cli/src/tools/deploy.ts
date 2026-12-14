import { join } from "node:path";
import { defineTool } from "@renxqoo/toolkit";
import type { AnyLocalTool } from "@renxqoo/toolkit/core/tool-contract";
import * as z from "zod";
import { loadConfig, saveConfig } from "../core/config/manager.ts";
import {
  createDefaultConfig,
  deploymentModes,
  deploymentProfiles,
  enabledComponentsForConfig,
} from "../core/config/schema.ts";
import { generateInitialSecrets, saveSecrets, secretsFilePath } from "../core/config/secrets.ts";
import { policyError } from "../core/errors.ts";
import { probeHostEnvironment, probeTcpPort } from "../core/host/probe.ts";
import { cleanupOldReleases, listLocalReleases } from "../core/release/manager.ts";
import {
  detectHostPlatform,
  planComponentUpdates,
  releaseFlavors,
  releasePlatforms,
  resolveEffectiveFlavor,
  serviceComponents,
} from "../core/release/manifest.ts";
import { createOfflineReleaseBundle } from "../core/release/sources.ts";
import { inspectReleaseManifest } from "../core/services/health.ts";
import {
  executeClusterUpdate,
  installCluster,
  planClusterUpdate,
} from "../core/services/lifecycle.ts";
import { executeSelfUpdate, uninstallCluster } from "../core/services/maintenance.ts";
import { executeClusterRollback, planClusterRollback } from "../core/services/recovery.ts";
import {
  collectProtectedReleaseKeys,
  previewRemoteRelay,
  runRemoteRelayInstall,
  runRemoteRelayUpdate,
  withSource,
  type ToolContextFactory,
} from "./deploy-relay.ts";

export function createDeployTools(factory: ToolContextFactory): AnyLocalTool[] {
  const { deps } = factory;

  const initTool = defineTool({
    name: "init",
    group: "lifecycle",
    description: "Initialize /etc/stg/config.yaml and generate cryptographic secrets",
    requireAuth: false,
    input: z.object({
      profile: z.enum(deploymentProfiles).optional(),
      mode: z.enum(deploymentModes).optional(),
      flavor: z.enum(releaseFlavors).optional(),
      apiDomain: z.string().min(1).optional(),
      adminDomain: z.string().min(1).optional(),
      clientDomain: z.string().min(1).optional(),
      postgresMode: z.enum(["external", "local"]).optional(),
      postgresHost: z.string().min(1).optional(),
      postgresPort: z.number().int().min(1).max(65535).optional(),
      redisMode: z.enum(["external", "local", "sentinel", "disabled"]).optional(),
      redisSentinelUrls: z.array(z.string().min(1)).optional(),
      redisSentinelMaster: z.string().min(1).optional(),
      components: z.array(z.enum(serviceComponents)).min(1).optional(),
      bootstrapAdminEmail: z.string().email().optional(),
      force: z.boolean().optional(),
      allowDestructiveRotation: z.boolean().optional(),
    }),
    policy: { mode: "write", confirmation: "none", dryRun: true },
    async dryRunPreview(_ctx, input) {
      const cfg = createDefaultConfig({
        ...(input.profile ? { profile: input.profile } : {}),
        ...(input.mode ? { mode: input.mode } : {}),
        ...(input.flavor ? { flavor: input.flavor } : {}),
        ...(input.apiDomain ? { apiDomain: input.apiDomain } : {}),
        ...(input.adminDomain ? { adminDomain: input.adminDomain } : {}),
        ...(input.clientDomain ? { clientDomain: input.clientDomain } : {}),
        ...(input.postgresMode ? { postgresMode: input.postgresMode } : {}),
        ...(input.postgresHost ? { postgresHost: input.postgresHost } : {}),
        ...(input.postgresPort ? { postgresPort: input.postgresPort } : {}),
        ...(input.redisMode ? { redisMode: input.redisMode } : {}),
        ...(input.redisSentinelUrls ? { redisSentinelUrls: input.redisSentinelUrls } : {}),
        ...(input.redisSentinelMaster ? { redisSentinelMaster: input.redisSentinelMaster } : {}),
        ...(input.components ? { components: input.components } : {}),
      });
      return {
        data: {
          etcDir: deps.paths.etcDir,
          config: cfg,
          enabledComponents: enabledComponentsForConfig(cfg),
          isInstalled: deps.store.getCurrentGeneration() !== null,
          willOverwriteSecrets: Boolean(input.force),
        },
      };
    },
    async run(_ctx, input) {
      return deps.store.withHostLock(async () => {
        const hadSecrets = await deps.host.exists(secretsFilePath(deps.paths.etcDir));
        const isInstalled = deps.store.getCurrentGeneration() !== null;
        if (hadSecrets && input.force && isInstalled && !input.allowDestructiveRotation) {
          throw policyError(
            "immutable_secret_protected",
            "Refusing to regenerate secrets with --force on an installed host because ENCRYPTION_KEY and KEY_PEPPER are immutable",
            "Omit --force to preserve existing secrets, or pass --allow-destructive-rotation only for a planned recovery",
          );
        }
        const cfg = createDefaultConfig({
          ...(input.profile ? { profile: input.profile } : {}),
          ...(input.mode ? { mode: input.mode } : {}),
          ...(input.flavor ? { flavor: input.flavor } : {}),
          ...(input.apiDomain ? { apiDomain: input.apiDomain } : {}),
          ...(input.adminDomain ? { adminDomain: input.adminDomain } : {}),
          ...(input.clientDomain ? { clientDomain: input.clientDomain } : {}),
          ...(input.postgresMode ? { postgresMode: input.postgresMode } : {}),
          ...(input.postgresHost ? { postgresHost: input.postgresHost } : {}),
          ...(input.postgresPort ? { postgresPort: input.postgresPort } : {}),
          ...(input.redisMode ? { redisMode: input.redisMode } : {}),
          ...(input.redisSentinelUrls ? { redisSentinelUrls: input.redisSentinelUrls } : {}),
          ...(input.redisSentinelMaster ? { redisSentinelMaster: input.redisSentinelMaster } : {}),
          ...(input.components ? { components: input.components } : {}),
        });
        if (input.bootstrapAdminEmail) {
          cfg.console.bootstrap_admin_email = input.bootstrapAdminEmail;
        }
        const env = await probeHostEnvironment(deps.host);
        const pgPortOpen = await probeTcpPort(deps.host, cfg.postgres.host, cfg.postgres.port);
        const redisPortOpen =
          cfg.redis.mode !== "disabled"
            ? await probeTcpPort(deps.host, cfg.redis.host, cfg.redis.port)
            : false;

        const saved = await saveConfig(deps.host, deps.paths.etcDir, cfg);
        let generatedSecrets = false;
        if (!hadSecrets || input.force) {
          const initial = generateInitialSecrets({
            bootstrapAdmin: Boolean(input.bootstrapAdminEmail),
          });
          await saveSecrets(deps.paths.etcDir, initial.secrets, initial.pluginSigningPrivateKeyPem);
          generatedSecrets = true;
        }
        return {
          data: {
            initialized: true,
            configPath: saved.path,
            secretsPath: secretsFilePath(deps.paths.etcDir),
            generatedSecrets,
            flavor: cfg.release.flavor,
            enabledComponents: enabledComponentsForConfig(cfg),
            preflight: {
              platform: env.platform,
              cpuCount: env.cpuCount,
              totalMemoryMb: env.totalMemoryMb,
              postgresReachable: pgPortOpen,
              redisReachable: redisPortOpen,
            },
          },
        };
      });
    },
  });

  const installTool = defineTool({
    name: "install",
    group: "lifecycle",
    description: "Download, verify, initialize databases, and install Super Token Gateway services",
    requireAuth: false,
    input: z.object({
      version: z.string().min(1).optional(),
      flavor: z.enum(releaseFlavors).optional(),
      fromBundle: z.string().min(1).optional(),
      mirrorUrl: z.string().url().optional(),
      viaSsh: z.string().min(1).optional(),
    }),
    policy: { mode: "write", confirmation: "required", dryRun: true, idempotency: "optional" },
    async dryRunPreview(_ctx, input) {
      return withSource(
        factory,
        {
          ...(input.fromBundle ? { fromBundle: input.fromBundle } : {}),
          ...(input.mirrorUrl ? { mirrorUrl: input.mirrorUrl } : {}),
        },
        async (source) => {
          if (input.viaSsh) {
            return {
              data: await previewRemoteRelay({
                factory,
                source,
                action: "install",
                viaSsh: input.viaSsh,
                ...(input.version ? { version: input.version } : {}),
                ...(input.flavor ? { flavor: input.flavor } : {}),
              }),
            };
          }
          const cfg = await loadConfig(deps.paths.etcDir);
          const inspected = await inspectReleaseManifest({
            source,
            ...(input.version ? { version: input.version } : {}),
            includePrerelease: cfg.release.channel === "prerelease",
            trustedKeys: deps.trustedKeys,
            ...(deps.allowUnsigned !== undefined ? { allowUnsigned: deps.allowUnsigned } : {}),
          });
          const platform = deps.platform ?? detectHostPlatform();
          const targetFlavor = resolveEffectiveFlavor(
            inspected.manifest,
            input.flavor ?? cfg.release.flavor,
          );
          const enabled = enabledComponentsForConfig(cfg);
          const planned = planComponentUpdates({
            manifest: inspected.manifest,
            platform,
            flavor: targetFlavor,
            enabledComponents: enabled,
            installedDigests: {},
          });
          return {
            data: {
              action: "install",
              targetVersion: inspected.manifest.version,
              targetFlavor,
              components: planned.items.map((c) => c.component),
              estimatedDownloadBytes: planned.totalDownloadBytes,
              databasesToInitialize: [
                ...(cfg.gateway.enabled || cfg.worker.enabled ? [cfg.postgres.ledger_db] : []),
                ...(cfg.console.enabled ? [cfg.postgres.console_db] : []),
              ],
              systemUsers: [
                ...(cfg.gateway.enabled ? ["stg-gateway"] : []),
                ...(cfg.worker.enabled ? ["stg-worker"] : []),
                ...(cfg.console.enabled ? ["stg-console"] : []),
              ],
              proxyEnabled: cfg.proxy.enabled,
              domains: cfg.domain,
            },
          };
        },
      );
    },
    async run(ctx, input): Promise<{ data: Record<string, unknown> }> {
      return withSource(
        factory,
        {
          ...(input.fromBundle ? { fromBundle: input.fromBundle } : {}),
          ...(input.mirrorUrl ? { mirrorUrl: input.mirrorUrl } : {}),
        },
        async (source) => {
          if (input.viaSsh) {
            return {
              data: await runRemoteRelayInstall({
                factory,
                source,
                viaSsh: input.viaSsh,
                ...(input.version ? { version: input.version } : {}),
                ...(input.flavor ? { flavor: input.flavor } : {}),
              }),
            };
          }
          const res = await installCluster({
            deps,
            source,
            ...(input.version ? { version: input.version } : {}),
            ...(input.flavor ? { flavor: input.flavor } : {}),
            onProgress: (label, progress) =>
              ctx.onProgress?.({
                id: label,
                state: progress === 100 ? "succeeded" : "running",
                ...(progress !== undefined ? { progress } : {}),
              }),
          });
          return { data: res };
        },
      );
    },
  });

  const updateCheckTool = defineTool({
    name: "update.check",
    group: "lifecycle",
    description:
      "Check available updates, changelog, schema migrations, and rollback compatibility",
    requireAuth: false,
    input: z.object({
      version: z.string().min(1).optional(),
      flavor: z.enum(releaseFlavors).optional(),
      component: z.enum(serviceComponents).optional(),
      fromBundle: z.string().min(1).optional(),
      mirrorUrl: z.string().url().optional(),
    }),
    policy: { mode: "read" },
    async run(_ctx, input) {
      return withSource(
        factory,
        {
          ...(input.fromBundle ? { fromBundle: input.fromBundle } : {}),
          ...(input.mirrorUrl ? { mirrorUrl: input.mirrorUrl } : {}),
        },
        async (source) => {
          const plan = await planClusterUpdate({
            deps,
            source,
            ...(input.version ? { version: input.version } : {}),
            ...(input.flavor ? { flavor: input.flavor } : {}),
            ...(input.component ? { onlyComponent: input.component } : {}),
          });
          return {
            data: {
              currentVersion: plan.currentVersion ? `v${plan.currentVersion}` : null,
              currentFlavor: plan.currentFlavor,
              latestVersion: `v${plan.targetVersion}`,
              targetFlavor: plan.targetFlavor,
              availableFlavors: plan.availableFlavors,
              components: plan.components.map((c) => ({
                component: c.component,
                changed: c.changed,
                changelog: c.changelog,
                bytes: c.asset.bytes,
              })),
              databaseMigrations: {
                gateway: plan.gatewayMigrations,
                console: plan.consoleMigrations,
                total: plan.gatewayMigrations + plan.consoleMigrations,
                requiresStopWrite: plan.requiresStopWrite,
              },
              configChanges: {
                added: plan.configChangesAdded,
                breaking: plan.configChangesBreaking,
              },
              estimatedDownloadBytes: plan.totalDownloadBytes,
              rollbackCompatible: plan.rollbackCompatibleAfterUpdate,
            },
          };
        },
      );
    },
  });

  const updateTool = defineTool({
    name: "update",
    group: "lifecycle",
    description:
      "Update installed Super Token Gateway services with signature verification and health checks",
    requireAuth: false,
    input: z.object({
      component: z.enum(serviceComponents).optional(),
      version: z.string().min(1).optional(),
      flavor: z.enum(releaseFlavors).optional(),
      fromBundle: z.string().min(1).optional(),
      mirrorUrl: z.string().url().optional(),
      viaSsh: z.string().min(1).optional(),
      allowSchemaMigration: z.boolean().optional(),
      skipBackup: z.boolean().optional(),
    }),
    positionalArgs: ["component"],
    policy: { mode: "write", confirmation: "required", dryRun: true, idempotency: "optional" },
    async dryRunPreview(_ctx, input) {
      return withSource(
        factory,
        {
          ...(input.fromBundle ? { fromBundle: input.fromBundle } : {}),
          ...(input.mirrorUrl ? { mirrorUrl: input.mirrorUrl } : {}),
        },
        async (source) => {
          if (input.viaSsh) {
            return {
              data: await previewRemoteRelay({
                factory,
                source,
                action: "update",
                viaSsh: input.viaSsh,
                ...(input.version ? { version: input.version } : {}),
                ...(input.flavor ? { flavor: input.flavor } : {}),
                ...(input.component ? { component: input.component } : {}),
              }),
            };
          }
          const plan = await planClusterUpdate({
            deps,
            source,
            ...(input.version ? { version: input.version } : {}),
            ...(input.flavor ? { flavor: input.flavor } : {}),
            ...(input.component ? { onlyComponent: input.component } : {}),
          });
          return {
            data: {
              currentVersion: plan.currentVersion ? `v${plan.currentVersion}` : null,
              currentFlavor: plan.currentFlavor,
              targetVersion: `v${plan.targetVersion}`,
              targetFlavor: plan.targetFlavor,
              changedComponents: plan.components.filter((c) => c.changed).map((c) => c.component),
              estimatedDownloadBytes: plan.totalDownloadBytes,
              requiresSchemaMigration: plan.requiresSchemaMigration,
              requiresStopWrite: plan.requiresStopWrite,
              rollbackCompatibleAfterUpdate: plan.rollbackCompatibleAfterUpdate,
            },
          };
        },
      );
    },
    async run(ctx, input): Promise<{ data: Record<string, unknown> }> {
      return withSource(
        factory,
        {
          ...(input.fromBundle ? { fromBundle: input.fromBundle } : {}),
          ...(input.mirrorUrl ? { mirrorUrl: input.mirrorUrl } : {}),
        },
        async (source) => {
          if (input.viaSsh) {
            return {
              data: await runRemoteRelayUpdate({
                factory,
                source,
                viaSsh: input.viaSsh,
                ...(input.version ? { version: input.version } : {}),
                ...(input.flavor ? { flavor: input.flavor } : {}),
                ...(input.component ? { component: input.component } : {}),
                ...(input.allowSchemaMigration !== undefined
                  ? { allowSchemaMigration: input.allowSchemaMigration }
                  : {}),
                ...(input.skipBackup !== undefined ? { skipBackup: input.skipBackup } : {}),
              }),
            };
          }
          const res = await executeClusterUpdate({
            deps,
            source,
            ...(input.version ? { version: input.version } : {}),
            ...(input.flavor ? { flavor: input.flavor } : {}),
            ...(input.component ? { onlyComponent: input.component } : {}),
            ...(input.allowSchemaMigration !== undefined
              ? { allowSchemaMigration: input.allowSchemaMigration }
              : {}),
            ...(input.skipBackup !== undefined ? { skipBackup: input.skipBackup } : {}),
            onProgress: (label, progress) =>
              ctx.onProgress?.({
                id: label,
                state: progress === 100 ? "succeeded" : "running",
                ...(progress !== undefined ? { progress } : {}),
              }),
          });
          return { data: res };
        },
      );
    },
  });

  const selfUpdateTool = defineTool({
    name: "self.update",
    group: "lifecycle",
    description: "Update the stg CLI binary independently of Gateway services",
    requireAuth: false,
    input: z.object({
      version: z.string().min(1).optional(),
      flavor: z.enum(releaseFlavors).optional(),
      fromBundle: z.string().min(1).optional(),
      mirrorUrl: z.string().url().optional(),
    }),
    policy: { mode: "write", confirmation: "required", dryRun: true },
    async dryRunPreview(_ctx, input) {
      return {
        data: {
          currentCliVersion: factory.cliVersion,
          targetVersion: input.version ?? "latest",
          flavor: input.flavor ?? "aot",
          targetPath: join(deps.paths.optDir, "bin", "stg"),
        },
      };
    },
    async run(_ctx, input) {
      return withSource(
        factory,
        {
          ...(input.fromBundle ? { fromBundle: input.fromBundle } : {}),
          ...(input.mirrorUrl ? { mirrorUrl: input.mirrorUrl } : {}),
        },
        async (source) => {
          const res = await executeSelfUpdate({
            deps,
            source,
            currentCliVersion: factory.cliVersion,
            ...(input.version ? { targetVersion: input.version } : {}),
            ...(input.flavor ? { flavor: input.flavor } : {}),
          });
          return { data: res };
        },
      );
    },
  });

  const rollbackTool = defineTool({
    name: "rollback",
    group: "lifecycle",
    description:
      "Roll back services to the previous or specified installed release after compatibility verification",
    requireAuth: false,
    input: z.object({
      version: z.string().min(1).optional(),
      flavor: z.enum(releaseFlavors).optional(),
    }),
    positionalArgs: ["version"],
    policy: { mode: "write", confirmation: "required", dryRun: true },
    async dryRunPreview(_ctx, input) {
      const plan = await planClusterRollback({
        deps,
        ...(input.version ? { targetVersion: input.version } : {}),
        ...(input.flavor ? { targetFlavor: input.flavor } : {}),
      });
      return {
        data: {
          currentVersion: `v${plan.currentVersion}`,
          currentFlavor: plan.currentFlavor,
          targetVersion: `v${plan.targetVersion}`,
          targetFlavor: plan.targetFlavor,
          targetReleaseKey: plan.targetReleaseKey,
          artifactsIntact: plan.artifactsIntact,
          missingArtifacts: plan.missingArtifacts,
          databaseCompatible: plan.databaseCompatible,
          ...(plan.databaseReason ? { databaseReason: plan.databaseReason } : {}),
        },
      };
    },
    async run(ctx, input): Promise<{ data: Record<string, unknown> }> {
      const res = await executeClusterRollback({
        deps,
        ...(input.version ? { targetVersion: input.version } : {}),
        ...(input.flavor ? { targetFlavor: input.flavor } : {}),
        onProgress: (label, progress) =>
          ctx.onProgress?.({
            id: label,
            state: progress === 100 ? "succeeded" : "running",
            ...(progress !== undefined ? { progress } : {}),
          }),
      });
      return { data: res };
    },
  });

  const versionsTool = defineTool({
    name: "versions",
    group: "lifecycle",
    description: "List installed local releases and available remote releases",
    requireAuth: false,
    input: z.object({
      local: z.boolean().optional(),
      remote: z.boolean().optional(),
      includePrerelease: z.boolean().optional(),
      fromBundle: z.string().min(1).optional(),
    }),
    policy: { mode: "read" },
    async run(_ctx, input) {
      const showLocal = input.local || !input.remote;
      const showRemote = input.remote || !input.local;
      const current = deps.store.getCurrentGeneration();
      const local = showLocal ? await listLocalReleases(deps.paths) : [];
      let remote: Array<{
        version: string;
        tag: string;
        prerelease: boolean;
        publishedAt: string;
      }> = [];
      let remoteError: string | undefined;
      if (showRemote) {
        try {
          remote = await withSource(
            factory,
            input.fromBundle ? { fromBundle: input.fromBundle } : {},
            async (source) => [
              ...(await source.listReleases(
                input.includePrerelease !== undefined
                  ? { includePrerelease: input.includePrerelease }
                  : {},
              )),
            ],
          );
        } catch (error) {
          remoteError = error instanceof Error ? error.message : String(error);
        }
      }
      return {
        data: {
          currentReleaseKey: current?.releaseKey ?? null,
          local,
          remote,
          ...(remoteError ? { remoteError } : {}),
        },
      };
    },
  });

  const cleanupTool = defineTool({
    name: "cleanup",
    group: "lifecycle",
    description:
      "Remove old unused release directories while preserving active, current, and previous releases",
    requireAuth: false,
    input: z.object({
      keep: z.number().int().min(1).max(50).optional(),
    }),
    policy: { mode: "write", confirmation: "required", dryRun: true },
    async dryRunPreview(_ctx, input) {
      const res = await cleanupOldReleases({
        paths: deps.paths,
        keep: input.keep ?? 3,
        protectedKeys: collectProtectedReleaseKeys(deps.store),
        dryRun: true,
      });
      return { data: res };
    },
    async run(_ctx, input) {
      return deps.store.withHostLock(async () => {
        const res = await cleanupOldReleases({
          paths: deps.paths,
          keep: input.keep ?? 3,
          protectedKeys: collectProtectedReleaseKeys(deps.store),
          dryRun: false,
        });
        return { data: res };
      });
    },
  });

  const uninstallTool = defineTool({
    name: "uninstall",
    group: "lifecycle",
    description:
      "Stop and remove STG services while preserving PostgreSQL/Redis data and backups by default",
    requireAuth: false,
    input: z.object({
      purgeConfig: z.boolean().optional(),
      purgeData: z.boolean().optional(),
    }),
    policy: { mode: "write", confirmation: "required", dryRun: true },
    async dryRunPreview(_ctx, input) {
      return {
        data: {
          willRemoveOptSubdirs: ["active", "releases", "current", "previous"],
          willRemoveConfig: Boolean(input.purgeConfig),
          willRemoveSharedBackups: Boolean(input.purgeData),
          preservesDatabaseData: true,
        },
      };
    },
    async run(_ctx, input) {
      const res = await uninstallCluster({
        deps,
        ...(input.purgeConfig !== undefined ? { purgeConfig: input.purgeConfig } : {}),
        ...(input.purgeData !== undefined ? { purgeData: input.purgeData } : {}),
      });
      return { data: res };
    },
  });

  const releaseBundleTool = defineTool({
    name: "release.bundle",
    group: "release",
    description:
      "Download and package a verified offline release bundle (.tar.gz) for air-gapped servers",
    requireAuth: false,
    input: z.object({
      version: z.string().min(1),
      arch: z.enum(releasePlatforms).optional(),
      flavor: z.enum(releaseFlavors).optional(),
      out: z.string().min(1),
      fromBundle: z.string().min(1).optional(),
      mirrorUrl: z.string().url().optional(),
    }),
    policy: { mode: "write", confirmation: "none", dryRun: true },
    async dryRunPreview(_ctx, input) {
      return {
        data: {
          version: input.version,
          platform: input.arch ?? detectHostPlatform(),
          flavor: input.flavor ?? "aot",
          outputPath: input.out,
        },
      };
    },
    async run(_ctx, input) {
      return withSource(
        factory,
        {
          ...(input.fromBundle ? { fromBundle: input.fromBundle } : {}),
          ...(input.mirrorUrl ? { mirrorUrl: input.mirrorUrl } : {}),
        },
        async (source) => {
          const res = await createOfflineReleaseBundle({
            source,
            version: input.version,
            platform: input.arch ?? detectHostPlatform(),
            ...(input.flavor ? { flavor: input.flavor } : {}),
            outputPath: input.out,
            trustedKeys: deps.trustedKeys,
            ...(deps.allowUnsigned !== undefined ? { allowUnsigned: deps.allowUnsigned } : {}),
          });
          return { data: res };
        },
      );
    },
  });

  return [
    initTool,
    installTool,
    updateCheckTool,
    updateTool,
    selfUpdateTool,
    rollbackTool,
    versionsTool,
    cleanupTool,
    uninstallTool,
    releaseBundleTool,
  ];
}
