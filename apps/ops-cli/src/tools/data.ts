import { join } from "node:path";
import { defineTool } from "@renxqoo/toolkit";
import type { AnyLocalTool } from "@renxqoo/toolkit/core/tool-contract";
import * as z from "zod";
import {
  loadConfigAndSecrets,
  loadEffectiveConfig,
  requireAppliedConfig,
} from "../core/config/manager.ts";
import { loadSecrets } from "../core/config/secrets.ts";
import { validationError } from "../core/errors.ts";
import {
  createSshHostExecutor,
  validateSshHost,
  validateSshIdentityFile,
  validateSshUser,
} from "../core/host/executor.ts";
import { probeHostEnvironment } from "../core/host/probe.ts";
import { createBillingClient } from "../core/observe/billing.ts";
import {
  applyDatabaseRolesAndLogins,
  backupIdSchema,
  createDatabaseBackup,
  listDatabaseBackups,
  queryLiveSchemaVersions,
  runDatabaseMigrations,
  runMonthlyLedgerArchive,
  validateBackupId,
  verifyDatabaseBackup,
} from "../core/services/db.ts";
import { restoreClusterBackup } from "../core/services/maintenance.ts";
import type { ToolContextFactory } from "./deploy-relay.ts";

export function createDataTools(factory: ToolContextFactory): AnyLocalTool[] {
  const { deps } = factory;

  async function runningConfig() {
    const [config, secrets] = await Promise.all([
      loadEffectiveConfig(deps.paths.etcDir),
      loadSecrets(deps.paths.etcDir),
    ]);
    return { config, secrets };
  }

  async function deploymentConfig() {
    const loaded = await loadConfigAndSecrets(deps.paths.etcDir);
    if (deps.store.getCurrentGeneration())
      await requireAppliedConfig(deps.paths.etcDir, loaded.config);
    return loaded;
  }

  const dbStatusTool = defineTool({
    name: "db.status",
    group: "db",
    description: "Inspect live Gateway ledger and Console PostgreSQL schema versions",
    requireAuth: false,
    policy: { mode: "read" },
    async run() {
      const { config, secrets } = await runningConfig();
      const schemas = await queryLiveSchemaVersions(deps.host, config, secrets);
      const current = deps.store.getCurrentGeneration();
      return {
        data: {
          host: config.postgres.host,
          port: config.postgres.port,
          ledgerDatabase: config.postgres.ledger_db,
          consoleDatabase: config.postgres.console_db,
          liveGatewaySchema: schemas.gatewaySchema,
          liveConsoleSchema: schemas.consoleSchema,
          expectedGatewaySchema: current?.gatewaySchema ?? null,
          expectedConsoleSchema: current?.consoleSchema ?? null,
        },
      };
    },
  });

  const dbMigrateTool = defineTool({
    name: "db.migrate",
    group: "db",
    description: "Run ledger and Console migrations and refresh least-privilege PostgreSQL roles",
    requireAuth: false,
    policy: { mode: "write", confirmation: "required", dryRun: true },
    async dryRunPreview() {
      const { config, secrets } = await deploymentConfig();
      const live = await queryLiveSchemaVersions(deps.host, config, secrets);
      return {
        data: {
          ledgerDatabase: config.postgres.ledger_db,
          consoleDatabase: config.postgres.console_db,
          currentLiveSchemas: live,
        },
      };
    },
    async run() {
      return deps.store.withHostLock(async () => {
        const { config, secrets } = await deploymentConfig();
        const migrated = await runDatabaseMigrations({
          host: deps.host,
          paths: deps.paths,
          config,
          secrets,
        });
        await applyDatabaseRolesAndLogins({
          host: deps.host,
          paths: deps.paths,
          config,
          secrets,
        });
        const live = await queryLiveSchemaVersions(deps.host, config, secrets);
        return { data: { ...migrated, rolesApplied: true, liveSchemas: live } };
      });
    },
  });

  const dbRolesTool = defineTool({
    name: "db.roles",
    group: "db",
    description: "Re-apply PostgreSQL roles and reset service login passwords from local secrets",
    requireAuth: false,
    policy: { mode: "write", confirmation: "required", dryRun: true },
    async dryRunPreview() {
      const { config } = await deploymentConfig();
      return {
        data: {
          ledgerDatabase: config.postgres.ledger_db,
          consoleDatabase: config.postgres.console_db,
          resetsServiceLoginPasswords: true,
          roles: ["stg_data", "stg_control", "stg_worker", "stg_audit", "stg_console"],
        },
      };
    },
    async run() {
      return deps.store.withHostLock(async () => {
        const { config, secrets } = await deploymentConfig();
        await applyDatabaseRolesAndLogins({
          host: deps.host,
          paths: deps.paths,
          config,
          secrets,
          rotateExisting: true,
        });
        return { data: { applied: true } };
      });
    },
  });

  const dbArchiveTool = defineTool({
    name: "db.archive",
    group: "db",
    description: "Export or verify a monthly ledger archive using the stg_audit login",
    requireAuth: false,
    input: z.object({
      action: z.enum(["export", "verify"]),
      targetPath: z.string().min(1),
      month: z
        .string()
        .regex(/^\d{4}-\d{2}$/)
        .optional(),
    }),
    positionalArgs: ["action", "targetPath"],
    policy: { mode: "write", confirmation: "none", dryRun: true },
    async dryRunPreview(_ctx, input) {
      return {
        data: { action: input.action, month: input.month ?? null, targetPath: input.targetPath },
      };
    },
    async run(_ctx, input) {
      if (input.action === "export" && !input.month) {
        throw validationError(
          "missing_month",
          "Provide --month YYYY-MM when exporting an archive",
          undefined,
          "month",
        );
      }
      const { config, secrets } = await deploymentConfig();
      const res = await runMonthlyLedgerArchive({
        host: deps.host,
        paths: deps.paths,
        config,
        secrets,
        action: input.action,
        ...(input.month ? { month: input.month } : {}),
        targetPath: input.targetPath,
      });
      return { data: res };
    },
  });

  const backupCreateTool = defineTool({
    name: "backup.create",
    group: "backup",
    description: "Create checksummed pg_dump logical backups of ledger and Console databases",
    requireAuth: false,
    input: z.object({
      reason: z.string().min(1).optional(),
    }),
    policy: { mode: "write", confirmation: "none", dryRun: true },
    async dryRunPreview(_ctx, input) {
      const { config } = await deploymentConfig();
      return {
        data: {
          reason: input.reason ?? "manual",
          databases: [
            ...(config.gateway.enabled || config.worker.enabled ? [config.postgres.ledger_db] : []),
            ...(config.console.enabled ? [config.postgres.console_db] : []),
          ],
        },
      };
    },
    async run(_ctx, input) {
      return deps.store.withHostLock(async () => {
        const { config, secrets } = await deploymentConfig();
        const manifest = await createDatabaseBackup({
          host: deps.host,
          paths: deps.paths,
          config,
          secrets,
          reason: input.reason ?? "manual",
        });
        return { data: manifest };
      });
    },
  });

  const backupListTool = defineTool({
    name: "backup.list",
    group: "backup",
    description: "List recorded database backups under /opt/stg/shared/backups",
    requireAuth: false,
    policy: { mode: "read" },
    async run() {
      const backups = await listDatabaseBackups(deps.paths);
      return { data: { backups } };
    },
  });

  const backupVerifyTool = defineTool({
    name: "backup.verify",
    group: "backup",
    description: "Verify SHA-256 integrity of a stored database backup",
    requireAuth: false,
    input: z.object({
      backupId: backupIdSchema,
    }),
    positionalArgs: ["backupId"],
    policy: { mode: "read" },
    async run(_ctx, input) {
      const verified = await verifyDatabaseBackup(deps.paths, validateBackupId(input.backupId));
      return { data: verified };
    },
  });

  const backupRestoreTool = defineTool({
    name: "backup.restore",
    group: "backup",
    description:
      "Restore ledger and Console databases from a verified backup during maintenance window",
    requireAuth: false,
    input: z.object({
      backupId: backupIdSchema,
    }),
    positionalArgs: ["backupId"],
    policy: { mode: "write", confirmation: "required", dryRun: true },
    async dryRunPreview(_ctx, input) {
      const { config } = await deploymentConfig();
      const verified = await verifyDatabaseBackup(
        deps.paths,
        validateBackupId(input.backupId),
        config,
      );
      return {
        data: {
          backupId: input.backupId,
          valid: verified.valid,
          databases: verified.manifest.files.map((f) => f.database),
          warning:
            "Restoring replaces live database contents; services will enter maintenance mode",
        },
      };
    },
    async run(_ctx, input) {
      const res = await restoreClusterBackup({ deps, backupId: input.backupId });
      return { data: res };
    },
  });

  const billingCheckTool = defineTool({
    name: "billing.check",
    group: "billing",
    description: "Verify ledger double-entry conservation via Gateway private auditor API",
    requireAuth: false,
    policy: { mode: "read" },
    async run() {
      const { config, secrets } = await runningConfig();
      const client = createBillingClient(deps.host, config, secrets);
      const conservation = await client.checkConservation();
      return { data: conservation };
    },
  });

  const billingHoldsTool = defineTool({
    name: "billing.holds",
    group: "billing",
    description: "Inspect currently open/pending billing holds",
    requireAuth: false,
    input: z.object({
      state: z.enum(["HELD", "SETTLED", "RELEASED", "UNKNOWN", "CONFLICT"]).optional(),
      limit: z.number().int().min(1).max(500).optional(),
    }),
    policy: { mode: "read" },
    async run(_ctx, input) {
      const { config, secrets } = await runningConfig();
      const client = createBillingClient(deps.host, config, secrets);
      return { data: await client.listHolds(input.limit ?? 50, input.state ?? "HELD") };
    },
  });

  const billingReconciliationTool = defineTool({
    name: "billing.reconciliation",
    group: "billing",
    description: "Inspect open supplier reconciliation cases",
    requireAuth: false,
    input: z.object({
      limit: z.number().int().min(1).max(500).optional(),
    }),
    policy: { mode: "read" },
    async run(_ctx, input) {
      const { config, secrets } = await runningConfig();
      const client = createBillingClient(deps.host, config, secrets);
      return { data: await client.listReconciliationCases(input.limit ?? 50) };
    },
  });

  const billingSummaryTool = defineTool({
    name: "billing.summary",
    group: "billing",
    description: "Inspect financial summary via Gateway private auditor API",
    requireAuth: false,
    policy: { mode: "read" },
    async run() {
      const { config, secrets } = await runningConfig();
      const client = createBillingClient(deps.host, config, secrets);
      return { data: await client.financeSummary() };
    },
  });

  const nodeListTool = defineTool({
    name: "node.list",
    group: "node",
    description: "List registered SSH cluster nodes",
    requireAuth: false,
    policy: { mode: "read" },
    async run() {
      return { data: { nodes: deps.store.listNodes() } };
    },
  });

  const nodeAddTool = defineTool({
    name: "node.add",
    group: "node",
    description: "Register or update an SSH-managed cluster node",
    requireAuth: false,
    input: z.object({
      name: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/),
      host: z
        .string()
        .min(1)
        .refine((h) => {
          try {
            validateSshHost(h);
            return true;
          } catch {
            return false;
          }
        }, "Invalid SSH host"),
      user: z
        .string()
        .min(1)
        .refine((u) => {
          try {
            validateSshUser(u);
            return true;
          } catch {
            return false;
          }
        }, "Invalid SSH user")
        .optional(),
      port: z.number().int().min(1).max(65535).optional(),
      role: z.enum(["all", "gateway", "worker", "console"]).optional(),
      identityFile: z
        .string()
        .min(1)
        .refine((p) => {
          try {
            validateSshIdentityFile(p);
            return true;
          } catch {
            return false;
          }
        }, "Invalid SSH identity file path")
        .optional(),
      sudo: z.boolean().optional(),
    }),
    positionalArgs: ["name", "host"],
    policy: { mode: "write", confirmation: "none", dryRun: true },
    async dryRunPreview(_ctx, input) {
      return {
        data: {
          name: input.name,
          host: input.host,
          user: input.user ?? "root",
          port: input.port ?? 22,
          role: input.role ?? "all",
        },
      };
    },
    async run(_ctx, input) {
      const node = deps.store.upsertNode({
        name: input.name,
        host: input.host,
        user: input.user ?? "root",
        port: input.port ?? 22,
        role: input.role ?? "all",
        ...(input.identityFile ? { identityFile: input.identityFile } : {}),
        sudo: Boolean(input.sudo),
      });
      return { data: { node } };
    },
  });

  const nodeRemoveTool = defineTool({
    name: "node.remove",
    group: "node",
    description: "Remove a node from the local cluster registry",
    requireAuth: false,
    input: z.object({
      name: z.string().min(1),
    }),
    positionalArgs: ["name"],
    policy: { mode: "write", confirmation: "required", dryRun: true },
    async dryRunPreview(_ctx, input) {
      return { data: { name: input.name, exists: deps.store.getNode(input.name) !== null } };
    },
    async run(_ctx, input) {
      const removed = deps.store.removeNode(input.name);
      return { data: { name: input.name, removed } };
    },
  });

  const nodeStatusTool = defineTool({
    name: "node.status",
    group: "node",
    description: "Probe SSH reachability and remote STG status across registered nodes",
    requireAuth: false,
    input: z.object({
      name: z.string().min(1).optional(),
    }),
    positionalArgs: ["name"],
    policy: { mode: "read" },
    async run(_ctx, input) {
      let nodes;
      if (input.name) {
        const found = deps.store.getNode(input.name);
        if (!found) {
          throw validationError(
            "node_not_found",
            `Node '${input.name}' is not registered`,
            "Run `stg node list` to inspect registered nodes",
            "name",
          );
        }
        nodes = [found];
      } else {
        nodes = deps.store.listNodes();
      }
      const results = await Promise.all(
        nodes.map(async (node) => {
          const sshTarget = `${node.user}@${node.host}`;
          const ssh = factory.resolveRemoteHost
            ? factory.resolveRemoteHost(sshTarget)
            : createSshHostExecutor({
                host: node.host,
                user: node.user,
                port: node.port,
                ...(node.identityFile ? { identityFile: node.identityFile } : {}),
                sudo: node.sudo,
              });
          try {
            const env = await probeHostEnvironment(ssh);
            const stgBin = join(deps.paths.optDir, "bin", "stg");
            const statusRes = await ssh.exec(stgBin, ["status", "--json"], { timeoutMs: 10_000 });
            let parsedStatus: Record<string, unknown> | null = null;
            let statusError: string | undefined;
            if (statusRes.exitCode === 0) {
              try {
                parsedStatus = JSON.parse(statusRes.stdout) as Record<string, unknown>;
              } catch (parseErr) {
                statusError = `Invalid status JSON: ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`;
              }
            } else {
              statusError = statusRes.stderr.trim() || `stg status exited ${statusRes.exitCode}`;
            }
            return {
              name: node.name,
              host: node.host,
              role: node.role,
              reachable: true,
              platform: env.platform,
              status: parsedStatus,
              ...(statusError ? { statusError } : {}),
            };
          } catch (error) {
            return {
              name: node.name,
              host: node.host,
              role: node.role,
              reachable: false,
              error: error instanceof Error ? error.message : String(error),
            };
          }
        }),
      );
      return { data: { nodes: results } };
    },
  });

  return [
    dbStatusTool,
    dbMigrateTool,
    dbRolesTool,
    dbArchiveTool,
    backupCreateTool,
    backupListTool,
    backupVerifyTool,
    backupRestoreTool,
    billingCheckTool,
    billingHoldsTool,
    billingReconciliationTool,
    billingSummaryTool,
    nodeListTool,
    nodeAddTool,
    nodeRemoveTool,
    nodeStatusTool,
  ];
}
