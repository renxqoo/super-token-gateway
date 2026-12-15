import { existsSync } from "node:fs";
import { mkdir, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { internalError, policyError, validationError } from "../errors.ts";
import type { HostExecutor } from "../host/executor.ts";
import type { ReleasePlatform } from "../release/manifest.ts";
import { sha256Bytes } from "../release/signing.ts";
import { unitsForConfig } from "../services/systemd.ts";
import type { StgPaths } from "../state/store.ts";
import { compileDesiredState, type CompiledDesiredState, type RenderedFile } from "./compiler.ts";
import { stgConfigSchema, type StgConfig } from "./schema.ts";
import { loadSecrets, type StgSecrets } from "./secrets.ts";
import { parseYaml, stringifyYaml } from "./yaml.ts";

export type ConfigChangeItem = {
  path: string;
  before: unknown;
  after: unknown;
};

export type ComponentImpactAction = "none" | "reload" | "restart" | "rolling-restart";

export type RemovedFileMeta = {
  path: string;
  mode: number;
  ownerGroup?: string;
};

export type ConfigDiffResult = {
  hasChanges: boolean;
  changes: ConfigChangeItem[];
  impacts: Record<
    "gateway" | "worker" | "console-api" | "caddy" | "monitoring",
    ComponentImpactAction
  >;
  renderedFilesChanged: string[];
  removedFiles: string[];
  removedFileMeta: RemovedFileMeta[];
  addedUnits: string[];
  removedUnits: string[];
};

export type ConfigRevisionSummary = {
  revision: string;
  createdAt: string;
  sha256: string;
  reason?: string;
};

export function configFilePath(etcDir: string): string {
  return join(etcDir, "config.yaml");
}

export function configHistoryDir(etcDir: string): string {
  return join(etcDir, "history");
}

function appliedConfigMarkerPath(etcDir: string): string {
  return join(etcDir, "rendered", "applied-config.yaml");
}

export async function loadAppliedConfig(etcDir: string): Promise<StgConfig | null> {
  const path = appliedConfigMarkerPath(etcDir);
  if (!existsSync(path)) return null;
  return stgConfigSchema.parse(parseYaml(await readFile(path, "utf8")));
}

export async function loadEffectiveConfig(etcDir: string): Promise<StgConfig> {
  return (await loadAppliedConfig(etcDir)) ?? loadConfig(etcDir);
}

export async function requireAppliedConfig(etcDir: string, config: StgConfig): Promise<void> {
  const applied = await loadAppliedConfig(etcDir);
  if (!applied || JSON.stringify(applied) !== JSON.stringify(config)) {
    throw policyError(
      "config_not_applied",
      "Deployment configuration differs from the applied configuration",
      "Review stg config diff and run stg config apply before proceeding",
    );
  }
}

export async function loadConfig(etcDir: string): Promise<StgConfig> {
  const file = configFilePath(etcDir);
  if (!existsSync(file)) {
    throw validationError(
      "config_missing",
      `Configuration file not found at ${file}`,
      "Run `stg init` first to initialize configuration",
    );
  }
  const text = await readFile(file, "utf8");
  const raw = parseYaml(text);
  const parsed = stgConfigSchema.safeParse(raw);
  if (!parsed.success) {
    throw validationError(
      "invalid_config",
      `Invalid config.yaml: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`,
      "Run `stg config validate` to inspect schema issues",
    );
  }
  return parsed.data;
}

export async function saveConfig(
  host: HostExecutor,
  etcDir: string,
  config: StgConfig,
): Promise<{ path: string; sha256: string }> {
  const validated = stgConfigSchema.parse(config);
  const yaml = stringifyYaml(validated);
  const path = configFilePath(etcDir);
  await host.writeFileAtomic(path, yaml, 0o640);
  return { path, sha256: sha256Bytes(yaml) };
}

export function validateConfigObject(raw: unknown): {
  valid: boolean;
  config?: StgConfig;
  issues: Array<{ path: string; message: string }>;
} {
  const parsed = stgConfigSchema.safeParse(raw);
  if (parsed.success) {
    return { valid: true, config: parsed.data, issues: [] };
  }
  return {
    valid: false,
    issues: parsed.error.issues.map((issue) => ({
      path: issue.path.join("."),
      message: issue.message,
    })),
  };
}

function parseScalarValue(raw: string): unknown {
  if (raw === "true") return true;
  if (raw === "false") return false;
  if (raw === "null") return null;
  if (/^-?\d+$/.test(raw)) return Number(raw);
  if (/^-?\d+\.\d+$/.test(raw)) return Number(raw);
  if ((raw.startsWith("[") && raw.endsWith("]")) || (raw.startsWith("{") && raw.endsWith("}"))) {
    try {
      return JSON.parse(raw);
    } catch {
      return raw;
    }
  }
  return raw;
}

function unwrapZodObjectShape(schema: unknown): Record<string, unknown> | null {
  let cur = schema as { shape?: Record<string, unknown>; unwrap?: () => unknown } | undefined;
  while (cur && typeof cur === "object") {
    if (cur.shape && typeof cur.shape === "object") return cur.shape;
    if (typeof cur.unwrap === "function") {
      cur = cur.unwrap() as typeof cur;
      continue;
    }
    break;
  }
  return null;
}

function readNestedValue(obj: unknown, segments: readonly string[]): unknown {
  let cursor = obj;
  for (const seg of segments) {
    if (!cursor || typeof cursor !== "object" || !Object.hasOwn(cursor, seg)) return undefined;
    cursor = (cursor as Record<string, unknown>)[seg];
  }
  return cursor;
}

export function setConfigKeyOnObject(
  config: StgConfig,
  dotPath: string,
  rawValue: string,
): { next: StgConfig; previousValue: unknown; nextValue: unknown } {
  const segments = dotPath
    .split(".")
    .map((s) => s.trim())
    .filter(Boolean);
  if (segments.length === 0) {
    throw validationError(
      "invalid_config_key",
      "Config key path cannot be empty",
      undefined,
      "key",
    );
  }
  for (const segment of segments) {
    if (segment === "__proto__" || segment === "constructor" || segment === "prototype") {
      throw validationError(
        "invalid_config_key",
        `Forbidden key segment "${segment}"`,
        undefined,
        "key",
      );
    }
  }
  let schemaCursor: unknown = stgConfigSchema;
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]!;
    const shape = unwrapZodObjectShape(schemaCursor);
    if (!shape || !Object.hasOwn(shape, seg)) {
      throw validationError(
        "unknown_config_key",
        `Unknown config key "${segments.slice(0, i + 1).join(".")}"`,
        undefined,
        "key",
      );
    }
    schemaCursor = shape[seg];
  }
  const cloned = structuredClone(config) as Record<string, unknown>;
  let cursor: Record<string, unknown> = cloned;
  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i]!;
    const current = cursor[seg];
    if (!current || typeof current !== "object" || Array.isArray(current)) {
      throw validationError(
        "unknown_config_key",
        `Unknown config section "${segments.slice(0, i + 1).join(".")}"`,
        undefined,
        "key",
      );
    }
    cursor = current as Record<string, unknown>;
  }
  const leaf = segments[segments.length - 1]!;
  const previousValue = cursor[leaf];
  const isUnset = rawValue === "null";
  let candidateValue: unknown;
  if (isUnset) {
    delete cursor[leaf];
    candidateValue = undefined;
  } else {
    candidateValue = typeof previousValue === "string" ? rawValue : parseScalarValue(rawValue);
    cursor[leaf] = candidateValue;
  }

  let parsed = stgConfigSchema.safeParse(cloned);
  if (!parsed.success && !isUnset && typeof candidateValue !== "string") {
    cursor[leaf] = rawValue;
    const retried = stgConfigSchema.safeParse(cloned);
    if (retried.success) {
      parsed = retried;
    }
  }
  if (!parsed.success) {
    throw validationError(
      "invalid_config_value",
      `Setting "${dotPath}" failed validation: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`,
      undefined,
      "value",
    );
  }
  const nextValue = readNestedValue(parsed.data, segments);
  return { next: parsed.data, previousValue, nextValue };
}

function collectObjectDiff(
  before: unknown,
  after: unknown,
  prefix: string,
  out: ConfigChangeItem[],
): void {
  if (JSON.stringify(before) === JSON.stringify(after)) return;
  if (
    before &&
    after &&
    typeof before === "object" &&
    typeof after === "object" &&
    !Array.isArray(before) &&
    !Array.isArray(after)
  ) {
    const bObj = before as Record<string, unknown>;
    const aObj = after as Record<string, unknown>;
    const keys = new Set([...Object.keys(bObj), ...Object.keys(aObj)]);
    for (const key of [...keys].sort()) {
      const nextPrefix = prefix ? `${prefix}.${key}` : key;
      collectObjectDiff(bObj[key], aObj[key], nextPrefix, out);
    }
    return;
  }
  out.push({ path: prefix, before, after });
}

export async function computeConfigDiff(params: {
  paths: StgPaths;
  desiredConfig: StgConfig;
  secrets: StgSecrets;
  targetPlatform?: ReleasePlatform;
}): Promise<{ diff: ConfigDiffResult; desired: CompiledDesiredState }> {
  const compileOpts = params.targetPlatform ? { targetPlatform: params.targetPlatform } : undefined;
  const desired = compileDesiredState(
    params.desiredConfig,
    params.secrets,
    params.paths,
    compileOpts,
  );
  const appliedConfig = await loadAppliedConfig(params.paths.etcDir);

  const changes: ConfigChangeItem[] = [];
  if (appliedConfig) {
    collectObjectDiff(appliedConfig, params.desiredConfig, "", changes);
  } else {
    changes.push({ path: "*", before: null, after: "initial_apply" });
  }

  const renderedFilesChanged: string[] = [];
  const removedFiles: string[] = [];
  const removedFileMeta: RemovedFileMeta[] = [];
  const changedComponents = new Set<RenderedFile["component"]>();
  const desiredPaths = new Set(desired.files.map((f) => f.path));

  for (const file of desired.files) {
    if (!existsSync(file.path)) {
      renderedFilesChanged.push(file.path);
      changedComponents.add(file.component);
      continue;
    }
    const existingText = await readFile(file.path, "utf8");
    if (sha256Bytes(existingText) !== file.sha256) {
      renderedFilesChanged.push(file.path);
      changedComponents.add(file.component);
    }
  }

  const addedUnits: string[] = [];
  const removedUnits: string[] = [];
  if (appliedConfig) {
    const previousCompiled = compileDesiredState(
      appliedConfig,
      params.secrets,
      params.paths,
      compileOpts,
    );
    for (const prevFile of previousCompiled.files) {
      if (!desiredPaths.has(prevFile.path) && existsSync(prevFile.path)) {
        removedFiles.push(prevFile.path);
        removedFileMeta.push({
          path: prevFile.path,
          mode: prevFile.mode,
          ...(prevFile.ownerGroup ? { ownerGroup: prevFile.ownerGroup } : {}),
        });
        changedComponents.add(prevFile.component);
      }
    }
    const prevUnits = new Set(unitsForConfig(appliedConfig, "all"));
    const nextUnits = new Set(unitsForConfig(params.desiredConfig, "all"));
    for (const unit of nextUnits) {
      if (!prevUnits.has(unit)) addedUnits.push(unit);
    }
    for (const unit of prevUnits) {
      if (!nextUnits.has(unit)) removedUnits.push(unit);
    }
  } else {
    addedUnits.push(...unitsForConfig(params.desiredConfig, "all"));
  }

  const impacts: ConfigDiffResult["impacts"] = {
    gateway: changedComponents.has("gateway")
      ? params.desiredConfig.gateway.replicas > 1
        ? "rolling-restart"
        : "restart"
      : "none",
    worker: changedComponents.has("worker") ? "restart" : "none",
    "console-api": changedComponents.has("console-api")
      ? params.desiredConfig.console.replicas > 1
        ? "rolling-restart"
        : "restart"
      : "none",
    caddy: changedComponents.has("caddy") ? "reload" : "none",
    monitoring: changedComponents.has("monitoring") ? "reload" : "none",
  };

  return {
    diff: {
      hasChanges:
        changes.length > 0 ||
        renderedFilesChanged.length > 0 ||
        removedFiles.length > 0 ||
        addedUnits.length > 0 ||
        removedUnits.length > 0,
      changes,
      impacts,
      renderedFilesChanged,
      removedFiles,
      removedFileMeta,
      addedUnits,
      removedUnits,
    },
    desired,
  };
}

export async function listConfigHistory(etcDir: string): Promise<ConfigRevisionSummary[]> {
  const dir = configHistoryDir(etcDir);
  if (!existsSync(dir)) return [];
  const entries = await readdir(dir, { withFileTypes: true });
  const items: ConfigRevisionSummary[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith("rev-")) continue;
    const metaPath = join(dir, entry.name, "metadata.json");
    if (!existsSync(metaPath)) continue;
    try {
      const meta = JSON.parse(await readFile(metaPath, "utf8")) as ConfigRevisionSummary;
      items.push(meta);
    } catch {
      continue;
    }
  }
  return items.sort((a, b) => Number(b.revision.slice(4)) - Number(a.revision.slice(4)));
}

export async function snapshotCurrentConfig(
  host: HostExecutor,
  etcDir: string,
  reason?: string,
): Promise<ConfigRevisionSummary | null> {
  const appliedMarker = appliedConfigMarkerPath(etcDir);
  const src = existsSync(appliedMarker) ? appliedMarker : configFilePath(etcDir);
  if (!existsSync(src)) return null;
  const content = await readFile(src, "utf8");
  const history = await listConfigHistory(etcDir);
  const nextNumber = history.length > 0 ? Number(history[0]!.revision.replace(/^rev-/, "")) + 1 : 1;
  const revision = `rev-${String(nextNumber).padStart(4, "0")}`;
  const revDir = join(configHistoryDir(etcDir), revision);
  await mkdir(revDir, { recursive: true, mode: 0o700 });
  const summary: ConfigRevisionSummary = {
    revision,
    createdAt: new Date().toISOString(),
    sha256: sha256Bytes(content),
    ...(reason ? { reason } : {}),
  };
  await host.writeFileAtomic(join(revDir, "config.yaml"), content, 0o600);
  await host.writeFileAtomic(
    join(revDir, "metadata.json"),
    `${JSON.stringify(summary, null, 2)}\n`,
    0o600,
  );
  return summary;
}

export async function isHostRoot(host: HostExecutor): Promise<boolean> {
  if (host.kind === "local") {
    return process.getuid?.() === 0;
  }
  const res = await host.exec("id", ["-u"]);
  return res.exitCode === 0 && res.stdout.trim() === "0";
}

export async function writeCompiledFiles(params: {
  host: HostExecutor;
  paths: StgPaths;
  config: StgConfig;
  desired: CompiledDesiredState;
}): Promise<void> {
  await params.host.mkdir(params.paths.etcDir, 0o755);
  await params.host.mkdir(join(params.paths.etcDir, "rendered"), 0o755);
  const canChgrp = await isHostRoot(params.host);
  for (const file of params.desired.files) {
    await params.host.writeFileAtomic(file.path, file.content, file.mode);
    if (file.ownerGroup && canChgrp) {
      const chgrpRes = await params.host.exec("chgrp", [file.ownerGroup, file.path]);
      if (chgrpRes.exitCode !== 0) {
        throw internalError(
          "chgrp_failed",
          `Failed to set group ${file.ownerGroup} on ${file.path}: ${chgrpRes.stderr.trim()}`,
        );
      }
    }
  }
  await params.host.writeFileAtomic(
    appliedConfigMarkerPath(params.paths.etcDir),
    stringifyYaml(params.config),
    0o640,
  );
}

export async function loadHistoricalConfig(
  etcDir: string,
  revision?: string,
): Promise<{ revision: string; config: StgConfig }> {
  const history = await listConfigHistory(etcDir);
  if (history.length === 0) {
    throw validationError("no_config_history", "No historical configuration snapshots exist");
  }
  const selected = revision ? history.find((item) => item.revision === revision) : history[0];
  if (!selected) {
    throw validationError(
      "config_revision_not_found",
      `Config revision "${revision}" not found`,
      `Available revisions: ${history.map((h) => h.revision).join(", ")}`,
    );
  }
  const text = await readFile(
    join(configHistoryDir(etcDir), selected.revision, "config.yaml"),
    "utf8",
  );
  return {
    revision: selected.revision,
    config: stgConfigSchema.parse(parseYaml(text)),
  };
}

export async function loadConfigAndSecrets(etcDir: string): Promise<{
  config: StgConfig;
  secrets: StgSecrets;
}> {
  const [config, secrets] = await Promise.all([loadConfig(etcDir), loadSecrets(etcDir)]);
  return { config, secrets };
}
