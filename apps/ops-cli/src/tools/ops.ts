import { defineTool } from "@renxqoo/toolkit";
import type { AnyLocalTool } from "@renxqoo/toolkit/core/tool-contract";
import * as z from "zod";
import { loadEffectiveConfig } from "../core/config/manager.ts";
import type { StgConfig } from "../core/config/schema.ts";
import { loadSecrets, type StgSecrets } from "../core/config/secrets.ts";
import { collectClusterStatus, runSystemDoctor } from "../core/observe/status.ts";
import {
  readServiceLogs,
  requireSystemd,
  restartUnits,
  rollingRestartConsole,
  rollingRestartGateways,
  serviceTargetSchema,
  startUnits,
  stopUnits,
  unitsForConfig,
} from "../core/services/systemd.ts";
import type { ToolContextFactory } from "./deploy-relay.ts";

export function createOpsTools(factory: ToolContextFactory): AnyLocalTool[] {
  const { deps } = factory;

  const statusTool = defineTool({
    name: "status",
    group: "ops",
    description:
      "Show running version, service health, in-flight metrics, pending holds, and ledger conservation",
    requireAuth: false,
    input: z.object({
      checkRemote: z.boolean().optional(),
    }),
    policy: { mode: "read" },
    async run(_ctx, input) {
      const config = await loadEffectiveConfig(deps.paths.etcDir);
      const secrets = await loadSecrets(deps.paths.etcDir);
      let latestVersion: string | null = null;
      if (input.checkRemote) {
        try {
          const source = await factory.resolveSource();
          try {
            const list = await source.listReleases({
              includePrerelease: config.release.channel === "prerelease",
            });
            latestVersion = list[0]?.tag ?? null;
          } finally {
            await source.close?.();
          }
        } catch {
          latestVersion = null;
        }
      }
      const report = await collectClusterStatus({
        host: deps.host,
        config,
        secrets,
        store: deps.store,
        latestVersion,
      });
      return { data: report };
    },
  });

  const historyTool = defineTool({
    name: "history",
    group: "ops",
    description: "View audited CLI operation history and deployment generations",
    requireAuth: false,
    input: z.object({
      limit: z.number().int().min(1).max(200).optional(),
    }),
    policy: { mode: "read" },
    async run(_ctx, input) {
      const limit = input.limit ?? 30;
      return {
        data: {
          generations: deps.store.listGenerations(limit),
          operations: deps.store.listAudit(limit),
        },
      };
    },
  });

  const logsTool = defineTool({
    name: "logs",
    group: "ops",
    description: "Read recent service logs from systemd journald",
    requireAuth: false,
    input: z.object({
      service: serviceTargetSchema.optional(),
      lines: z.number().int().min(1).max(2000).optional(),
      since: z.string().min(1).optional(),
      level: z.string().min(1).optional(),
    }),
    positionalArgs: ["service"],
    policy: { mode: "read" },
    async run(_ctx, input) {
      const config = await loadEffectiveConfig(deps.paths.etcDir);
      const res = await readServiceLogs({
        host: deps.host,
        config,
        service: input.service ?? "all",
        lines: input.lines ?? 100,
        ...(input.since ? { since: input.since } : {}),
        ...(input.level ? { level: input.level } : {}),
      });
      return { data: res };
    },
  });

  const startTool = defineTool({
    name: "start",
    group: "service",
    description: "Start Super Token Gateway services",
    requireAuth: false,
    input: z.object({
      service: serviceTargetSchema.optional(),
    }),
    positionalArgs: ["service"],
    policy: { mode: "write", confirmation: "none", dryRun: true },
    async dryRunPreview(_ctx, input) {
      const config = await loadEffectiveConfig(deps.paths.etcDir);
      return { data: { action: "start", units: unitsForConfig(config, input.service ?? "all") } };
    },
    async run(_ctx, input) {
      return deps.store.withHostLock(async () => {
        const config = await loadEffectiveConfig(deps.paths.etcDir);
        const units = unitsForConfig(config, input.service ?? "all");
        if (!deps.skipServiceManagement) {
          await requireSystemd(deps.host);
          await startUnits(deps.host, units);
        }
        return { data: { started: true, units } };
      });
    },
  });

  const stopTool = defineTool({
    name: "stop",
    group: "service",
    description: "Gracefully stop Super Token Gateway services",
    requireAuth: false,
    input: z.object({
      service: serviceTargetSchema.optional(),
    }),
    positionalArgs: ["service"],
    policy: { mode: "write", confirmation: "required", dryRun: true },
    async dryRunPreview(_ctx, input) {
      const config = await loadEffectiveConfig(deps.paths.etcDir);
      return { data: { action: "stop", units: unitsForConfig(config, input.service ?? "all") } };
    },
    async run(_ctx, input) {
      return deps.store.withHostLock(async () => {
        const config = await loadEffectiveConfig(deps.paths.etcDir);
        const units = unitsForConfig(config, input.service ?? "all");
        if (!deps.skipServiceManagement) {
          await requireSystemd(deps.host);
          await stopUnits(deps.host, units, { ignoreMissing: false });
        }
        return { data: { stopped: true, units } };
      });
    },
  });

  const restartTool = defineTool({
    name: "restart",
    group: "service",
    description: "Rolling-restart Gateway/Console replicas or restart Worker/Caddy",
    requireAuth: false,
    input: z.object({
      service: serviceTargetSchema.optional(),
    }),
    positionalArgs: ["service"],
    policy: { mode: "write", confirmation: "none", dryRun: true },
    async dryRunPreview(_ctx, input) {
      const config = await loadEffectiveConfig(deps.paths.etcDir);
      return { data: { action: "restart", units: unitsForConfig(config, input.service ?? "all") } };
    },
    async run(_ctx, input) {
      return deps.store.withHostLock(async () => {
        const config = await loadEffectiveConfig(deps.paths.etcDir);
        const target = input.service ?? "all";
        const units = unitsForConfig(config, target);
        if (!deps.skipServiceManagement) {
          await requireSystemd(deps.host);
          if (target === "all" || target === "gateway") {
            await rollingRestartGateways(deps.host, config);
          }
          if (target === "all" || target === "worker") {
            await restartUnits(deps.host, unitsForConfig(config, "worker"));
          }
          if (target === "all" || target === "console-api") {
            await rollingRestartConsole(deps.host, config);
          }
          if (target === "all" || target === "caddy") {
            await restartUnits(deps.host, unitsForConfig(config, "caddy"));
          }
        }
        return { data: { restarted: true, units } };
      });
    },
  });

  const doctorTool = defineTool({
    name: "doctor",
    group: "ops",
    description: "Run host, dependency, database, Redis, Wasmtime, and service health diagnostics",
    requireAuth: false,
    policy: { mode: "read" },
    async run() {
      let config: StgConfig | null = null;
      let secrets: StgSecrets | null = null;
      try {
        config = await loadEffectiveConfig(deps.paths.etcDir);
      } catch {
        config = null;
      }
      try {
        secrets = await loadSecrets(deps.paths.etcDir);
      } catch {
        secrets = null;
      }
      const report = await runSystemDoctor({
        host: deps.host,
        paths: deps.paths,
        config,
        secrets,
      });
      return { data: report };
    },
  });

  return [statusTool, historyTool, logsTool, startTool, stopTool, restartTool, doctorTool];
}
