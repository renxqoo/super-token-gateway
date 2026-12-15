import { existsSync } from "node:fs";
import { createCli, createRuntime } from "@renxqoo/toolkit";
import type { ConfiguredCli } from "@renxqoo/toolkit/cli";
import type { RuntimePlugin, ToolRuntime } from "@renxqoo/toolkit/core/runtime";
import type { ToolDescriptor } from "@renxqoo/toolkit/core/tool-contract";
import { createLocalHostExecutor, type HostExecutor } from "./core/host/executor.ts";
import type { ClusterStatusReport } from "./core/observe/status.ts";
import type { ConfigDiffResult } from "./core/config/manager.ts";
import type { ReleasePlatform } from "./core/release/manifest.ts";
import { DEFAULT_TRUSTED_RELEASE_KEYS, type TrustedSigningKey } from "./core/release/signing.ts";
import type { ArtifactSource } from "./core/release/sources.ts";
import type { LifecycleRuntimeDeps } from "./core/services/health.ts";
import { serviceTargetSchema, type ServiceTarget } from "./core/services/systemd.ts";
import {
  createDeploymentStore,
  resolveStgPaths,
  type DeploymentStore,
  type StgPaths,
} from "./core/state/store.ts";
import { defaultResolveSource, type ToolContextFactory } from "./tools/deploy-relay.ts";
import { createAllStgTools } from "./tools/index.ts";

export const STG_CLI_VERSION = process.env.STG_CLI_VERSION ?? "0.1.0";
const EMBEDDED_RELEASE_PUBLIC_KEY_PEM = process.env.STG_EMBEDDED_RELEASE_PUBLIC_KEY_PEM ?? "";
const EMBEDDED_RELEASE_KEY_ID = process.env.STG_EMBEDDED_RELEASE_KEY_ID ?? "stg-release-2026-01";

export type CreateStgOptions = {
  version?: string;
  paths?: Partial<StgPaths>;
  host?: HostExecutor;
  store?: DeploymentStore;
  trustedKeys?: readonly TrustedSigningKey[];
  allowUnsigned?: boolean;
  skipServiceManagement?: boolean;
  skipDatabaseOperations?: boolean;
  platform?: ReleasePlatform;
  healthChecker?: LifecycleRuntimeDeps["healthChecker"];
  resolveSource?: ToolContextFactory["resolveSource"];
  resolveRemoteHost?: ToolContextFactory["resolveRemoteHost"];
  mcp?: boolean;
};

function normalizePem(raw: string | undefined): string {
  const trimmed = raw?.trim() ?? "";
  return trimmed.includes("\\n") ? trimmed.replaceAll("\\n", "\n") : trimmed;
}

export function loadTrustedKeysFromEnv(
  explicit?: readonly TrustedSigningKey[],
): readonly TrustedSigningKey[] {
  if (explicit) return explicit;
  const keys: TrustedSigningKey[] = [];
  const envPem = normalizePem(process.env.STG_RELEASE_PUBLIC_KEY_PEM);
  const envKeyId = process.env.STG_RELEASE_KEY_ID?.trim() || "stg-release-2026-01";
  if (envPem) {
    keys.push({ keyId: envKeyId, publicKeyPem: envPem });
  }
  const embeddedPem = normalizePem(EMBEDDED_RELEASE_PUBLIC_KEY_PEM);
  const embeddedKeyId = EMBEDDED_RELEASE_KEY_ID.trim() || "stg-release-2026-01";
  if (
    embeddedPem &&
    !keys.some((k) => k.keyId === embeddedKeyId && k.publicKeyPem === embeddedPem)
  ) {
    keys.push({ keyId: embeddedKeyId, publicKeyPem: embeddedPem });
  }
  return [...keys, ...DEFAULT_TRUSTED_RELEASE_KEYS];
}

export function resolveToolForArgv(
  argv: readonly string[],
  tools: readonly ToolDescriptor[],
): ToolDescriptor | null {
  const first = argv[0];
  if (!first || first.startsWith("-")) return null;
  const byName = new Map(tools.map((t) => [t.name, t]));
  const second = argv[1];
  if (second && !second.startsWith("-")) {
    const twoWord = byName.get(`${first}.${second}`);
    if (twoWord) return twoWord;
  }
  return byName.get(first) ?? null;
}

export function insertFlagBeforeDoubleDash(argv: readonly string[], flag: string): string[] {
  const sepIndex = argv.indexOf("--");
  if (sepIndex === -1) return [...argv, flag];
  return [...argv.slice(0, sepIndex), flag, ...argv.slice(sepIndex)];
}

export function parseLogsFollowOptions(argv: readonly string[]):
  | {
      ok: true;
      service: ServiceTarget;
      lines: number;
      since?: string;
      level?: string;
    }
  | {
      ok: false;
      error: string;
    } {
  let service: ServiceTarget = "all";
  let serviceSet = false;
  let lines = 100;
  let since: string | undefined;
  let level: string | undefined;

  const readRequiredValue = (idx: number): { value: string; nextIdx: number } | null => {
    const next = argv[idx + 1];
    if (!next || next.startsWith("-")) return null;
    return { value: next, nextIdx: idx + 1 };
  };

  for (let i = 1; i < argv.length; i++) {
    const token = argv[i]!;
    if (token === "--follow" || token === "-f") continue;
    if (token === "--lines" || token === "-n") {
      const read = readRequiredValue(i);
      if (!read) return { ok: false, error: `Missing value for ${token}` };
      i = read.nextIdx;
      const val = Number(read.value);
      if (!Number.isInteger(val) || val < 1 || val > 2000) {
        return { ok: false, error: "Invalid --lines value (expected integer 1..2000)" };
      }
      lines = val;
      continue;
    }
    if (token.startsWith("--lines=")) {
      const val = Number(token.slice("--lines=".length));
      if (!Number.isInteger(val) || val < 1 || val > 2000) {
        return { ok: false, error: "Invalid --lines value (expected integer 1..2000)" };
      }
      lines = val;
      continue;
    }
    if (token === "--since") {
      const read = readRequiredValue(i);
      if (!read) return { ok: false, error: "Missing value for --since" };
      i = read.nextIdx;
      since = read.value;
      continue;
    }
    if (token.startsWith("--since=")) {
      const val = token.slice("--since=".length);
      if (!val) return { ok: false, error: "Missing value for --since" };
      since = val;
      continue;
    }
    if (token === "--level") {
      const read = readRequiredValue(i);
      if (!read) return { ok: false, error: "Missing value for --level" };
      i = read.nextIdx;
      level = read.value;
      continue;
    }
    if (token.startsWith("--level=")) {
      const val = token.slice("--level=".length);
      if (!val) return { ok: false, error: "Missing value for --level" };
      level = val;
      continue;
    }
    if (token.startsWith("-")) {
      return { ok: false, error: `Unknown flag for logs --follow: ${token}` };
    }
    if (serviceSet) {
      return { ok: false, error: `Unexpected extra argument for logs --follow: ${token}` };
    }
    const parsed = serviceTargetSchema.safeParse(token);
    if (!parsed.success) {
      return {
        ok: false,
        error: `Unknown service target '${token}' (expected all, gateway, worker, console-api, or caddy)`,
      };
    }
    service = parsed.data;
    serviceSet = true;
  }
  return {
    ok: true,
    service,
    lines,
    ...(since ? { since } : {}),
    ...(level ? { level } : {}),
  };
}

function formatBytesMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatStatusHuman(raw: unknown): string {
  const report = raw as ClusterStatusReport;
  const lines = [
    `Super Token Gateway (${report.environment})`,
    `Current: ${report.currentVersion ?? "not installed"}${report.currentFlavor ? ` (${report.currentFlavor})` : ""}   Latest: ${report.latestVersion ?? "unknown"}   Updates: ${report.updatesAvailable}`,
    "",
    "Services:",
  ];
  for (const svc of report.services) {
    const bullet =
      svc.status === "Running" || svc.status === "Leader" || svc.status === "Healthy" ? "●" : "○";
    const portStr = svc.port !== null ? String(svc.port).padEnd(6) : "      ";
    const verStr = svc.version ? `${svc.version}${svc.flavor ? ` (${svc.flavor})` : ""}` : "";
    lines.push(
      `  ${bullet} ${svc.name.padEnd(14)} ${svc.status.padEnd(12)} ${portStr} ${verStr}${svc.detail ? `  [${svc.detail}]` : ""}`.trimEnd(),
    );
  }
  lines.push(
    "",
    `In-Flight: ${report.metrics.inFlight ?? "-"}   Error Rate: ${report.metrics.errorRatePercent !== null ? `${report.metrics.errorRatePercent}%` : "-"}   Pending Holds: ${report.metrics.pendingHolds ?? "-"}   Conservation: ${report.metrics.conservationOk === true ? "OK" : report.metrics.conservationOk === false ? "MISMATCH" : "-"}`,
  );
  return lines.join("\n");
}

function formatUpdateCheckHuman(raw: unknown): string {
  const data = raw as {
    currentVersion: string | null;
    currentFlavor: string | null;
    latestVersion: string;
    targetFlavor: string;
    components: Array<{ component: string; changed: boolean; changelog: string }>;
    databaseMigrations: {
      gateway: number;
      console: number;
      total: number;
      requiresStopWrite: boolean;
    };
    configChanges: { added: string[]; breaking: string[] };
    estimatedDownloadBytes: number;
    rollbackCompatible: boolean;
  };
  const lines = [
    `Current Version:  ${data.currentVersion ?? "none"}${data.currentFlavor ? ` (${data.currentFlavor})` : ""}`,
    `Target Version:   ${data.latestVersion} (${data.targetFlavor})`,
    "",
    "Components:",
    ...data.components.map(
      (c) => `  ${c.component.padEnd(14)} ${c.changed ? c.changelog || "updated" : "unchanged"}`,
    ),
    "",
    `DB Migrations:    ${data.databaseMigrations.total} (gateway=${data.databaseMigrations.gateway}, console=${data.databaseMigrations.console})${data.databaseMigrations.requiresStopWrite ? " [stop-write required]" : ""}`,
    `Config Added:     ${data.configChanges.added.length}   Breaking: ${data.configChanges.breaking.length}`,
    `Est. Download:    ${formatBytesMb(data.estimatedDownloadBytes)}`,
    `Rollback Compat:  ${data.rollbackCompatible ? "compatible" : "blocked after DB migration"}`,
  ];
  return lines.join("\n");
}

function formatConfigDiffHuman(raw: unknown): string {
  const diff = raw as ConfigDiffResult;
  if (!diff.hasChanges) return "No pending configuration changes.";
  const lines = ["Configuration Changes:"];
  for (const item of diff.changes) {
    lines.push(`  ${item.path}: ${JSON.stringify(item.before)} -> ${JSON.stringify(item.after)}`);
  }
  lines.push("", "Service Impact:");
  for (const [comp, action] of Object.entries(diff.impacts)) {
    lines.push(`  ${comp.padEnd(14)} ${action}`);
  }
  return lines.join("\n");
}

export function normalizeStgArgv(argv: readonly string[]): string[] {
  const out = [...argv];
  if (out[0] === "update" && out.includes("--check")) {
    const rest = out.slice(1).filter((token) => token !== "--check");
    return ["update.check", ...rest];
  }
  return out;
}

export function createStgRuntime(options: CreateStgOptions = {}): {
  runtime: ToolRuntime;
  cli: ConfiguredCli;
  deps: LifecycleRuntimeDeps;
  store: DeploymentStore;
  paths: StgPaths;
  close(): void;
} {
  const version = options.version ?? STG_CLI_VERSION;
  const paths = resolveStgPaths(options.paths);
  const host = options.host ?? createLocalHostExecutor();
  const ownsStore = !options.store;
  const store = options.store ?? createDeploymentStore(paths.varDir);
  const trustedKeys = loadTrustedKeysFromEnv(options.trustedKeys);
  const allowUnsigned = options.allowUnsigned ?? process.env.STG_ALLOW_UNSIGNED === "1";

  const deps: LifecycleRuntimeDeps = {
    host,
    paths,
    store,
    trustedKeys,
    allowUnsigned,
    cliVersion: version,
    ...(options.skipServiceManagement !== undefined
      ? { skipServiceManagement: options.skipServiceManagement }
      : {}),
    ...(options.skipDatabaseOperations !== undefined
      ? { skipDatabaseOperations: options.skipDatabaseOperations }
      : {}),
    ...(options.platform ? { platform: options.platform } : {}),
    ...(options.healthChecker ? { healthChecker: options.healthChecker } : {}),
  };

  const factory: ToolContextFactory = {
    cliVersion: version,
    deps,
    resolveSource:
      options.resolveSource ??
      ((sourceOpts): Promise<ArtifactSource> => defaultResolveSource(paths.etcDir, sourceOpts)),
    ...(options.resolveRemoteHost ? { resolveRemoteHost: options.resolveRemoteHost } : {}),
  };

  const auditPlugin: RuntimePlugin = {
    name: "stg-operation-audit",
    onSettled(record) {
      if (record.tool === "uninstall" && record.ok && !record.dryRun && !existsSync(store.dbPath)) {
        return;
      }
      try {
        store.recordAudit({
          traceId: record.traceId,
          tool: record.tool,
          channel: record.channel,
          dryRun: record.dryRun,
          ok: record.ok,
          startedAt: record.startedAt,
          durationMs: Math.round(record.durationMs),
          ...(record.error
            ? { errorCategory: record.error.category, errorSubtype: record.error.subtype }
            : {}),
        });
      } catch {
        return;
      }
    },
  };

  const tools = createAllStgTools(factory);
  const runtime = createRuntime({
    tools,
    plugins: [auditPlugin],
  });

  const cli = createCli({
    name: "stg",
    version,
    description:
      "Super Token Gateway release, configuration, rolling update, rollback, and billing operations CLI",
    runtime,
    mcp: options.mcp ?? true,
    defaultFormat: "auto",
    humanFormatters: {
      status: formatStatusHuman,
      "update.check": formatUpdateCheckHuman,
      "config.diff": formatConfigDiffHuman,
    },
  });

  return {
    runtime,
    cli,
    deps,
    store,
    paths,
    close() {
      if (ownsStore) store.close();
    },
  };
}
