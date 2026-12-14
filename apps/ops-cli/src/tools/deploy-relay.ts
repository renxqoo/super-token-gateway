import { dirname, join } from "node:path";
import { configFilePath, loadConfig } from "../core/config/manager.ts";
import {
  enabledComponentsForConfig,
  stgConfigSchema,
  type StgConfig,
} from "../core/config/schema.ts";
import { parseYaml } from "../core/config/yaml.ts";
import { internalError, validationError } from "../core/errors.ts";
import {
  createSshHostExecutor,
  validateSshHost,
  validateSshUser,
  type HostExecutor,
} from "../core/host/executor.ts";
import { probeHostEnvironment } from "../core/host/probe.ts";
import {
  resolveEffectiveFlavor,
  type ReleaseFlavor,
  type ServiceComponent,
} from "../core/release/manifest.ts";
import {
  createDirectGitHubSource,
  createOfflineBundleSource,
  relayReleaseToRemoteHost,
  resolveLocalGitHubToken,
  type ArtifactSource,
} from "../core/release/sources.ts";
import {
  inspectReleaseManifest,
  resolveTargetVersion,
  type LifecycleRuntimeDeps,
} from "../core/services/health.ts";
import type { DeploymentStore } from "../core/state/store.ts";

export type ToolContextFactory = {
  readonly cliVersion: string;
  readonly deps: LifecycleRuntimeDeps;
  resolveSource(options?: {
    fromBundle?: string;
    repo?: string;
    mirrorUrl?: string;
    token?: string;
  }): Promise<ArtifactSource>;
  resolveRemoteHost?(sshTarget: string): HostExecutor;
};

export async function defaultResolveSource(
  etcDir: string,
  options?: { fromBundle?: string; repo?: string; mirrorUrl?: string; token?: string },
): Promise<ArtifactSource> {
  if (options?.fromBundle) {
    return createOfflineBundleSource(options.fromBundle);
  }
  let repo = options?.repo ?? "renxqoo/super-token-gateway";
  let mirrorUrl = options?.mirrorUrl;
  try {
    const cfg = await loadConfig(etcDir);
    repo = options?.repo ?? cfg.release.repo;
    mirrorUrl = options?.mirrorUrl ?? cfg.release.mirror_url;
  } catch {
    void 0;
  }
  const token = mirrorUrl ? undefined : await resolveLocalGitHubToken(options?.token);
  return createDirectGitHubSource({
    repo,
    ...(token ? { token } : {}),
    ...(mirrorUrl ? { mirrorUrl } : {}),
  });
}

export function parseSshTarget(target: string): HostExecutor {
  const atIdx = target.lastIndexOf("@");
  const user = atIdx > 0 ? validateSshUser(target.slice(0, atIdx)) : undefined;
  const hostPort = atIdx > 0 ? target.slice(atIdx + 1) : target;
  let hostRaw = hostPort;
  let port: number | undefined;
  if (hostPort.startsWith("[")) {
    const closeIdx = hostPort.indexOf("]");
    if (closeIdx <= 1) {
      throw validationError("invalid_ssh_target", `Malformed IPv6 SSH target: "${target}"`);
    }
    hostRaw = hostPort.slice(1, closeIdx);
    const rest = hostPort.slice(closeIdx + 1);
    if (rest.startsWith(":")) {
      port = Number(rest.slice(1));
    } else if (rest.length > 0) {
      throw validationError("invalid_ssh_target", `Malformed SSH target: "${target}"`);
    }
  } else {
    const colonIdx = hostPort.lastIndexOf(":");
    if (colonIdx > 0 && hostPort.indexOf(":") === colonIdx) {
      hostRaw = hostPort.slice(0, colonIdx);
      port = Number(hostPort.slice(colonIdx + 1));
    }
  }
  if (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535)) {
    throw validationError("invalid_ssh_port", `Invalid SSH port in target: "${target}"`);
  }
  return createSshHostExecutor({
    host: validateSshHost(hostRaw),
    ...(user ? { user } : {}),
    ...(port !== undefined ? { port } : {}),
  });
}

export function collectProtectedReleaseKeys(store: DeploymentStore): Set<string> {
  const protectedKeys = new Set<string>();
  for (const gen of [store.getCurrentGeneration(), store.getPreviousGeneration()]) {
    if (!gen) continue;
    protectedKeys.add(gen.releaseKey);
    for (const comp of Object.values(gen.components)) {
      if (comp) protectedKeys.add(comp.releaseKey);
    }
  }
  return protectedKeys;
}

export async function withSource<T>(
  factory: ToolContextFactory,
  options: { fromBundle?: string; repo?: string; mirrorUrl?: string; token?: string },
  fn: (source: ArtifactSource) => Promise<T>,
): Promise<T> {
  const source = await factory.resolveSource(options);
  try {
    return await fn(source);
  } finally {
    await source.close?.();
  }
}

async function loadRemoteConfig(remoteHost: HostExecutor, etcDir: string): Promise<StgConfig> {
  const remotePath = configFilePath(etcDir);
  if (!(await remoteHost.exists(remotePath))) {
    throw validationError(
      "remote_config_missing",
      `Remote host ${remoteHost.target} does not have ${remotePath}`,
      `Run \`stg init\` on ${remoteHost.target} before relaying install/update via SSH`,
    );
  }
  const text = await remoteHost.readFile(remotePath);
  const parsed = stgConfigSchema.safeParse(parseYaml(text));
  if (!parsed.success) {
    throw validationError(
      "remote_invalid_config",
      `Invalid remote config.yaml on ${remoteHost.target}: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`,
    );
  }
  return parsed.data;
}

function buildRemoteTrustEnv(deps: LifecycleRuntimeDeps): Record<string, string> {
  const env: Record<string, string> = {};
  if (deps.allowUnsigned) {
    env.STG_ALLOW_UNSIGNED = "1";
  }
  const primaryKey = deps.trustedKeys[0];
  if (primaryKey) {
    env.STG_RELEASE_KEY_ID = primaryKey.keyId;
    env.STG_RELEASE_PUBLIC_KEY_PEM = primaryKey.publicKeyPem.trim().replaceAll("\n", "\\n");
  }
  return env;
}

export async function previewRemoteRelay(params: {
  factory: ToolContextFactory;
  source: ArtifactSource;
  action: "install" | "update";
  viaSsh: string;
  version?: string;
  flavor?: ReleaseFlavor;
  component?: ServiceComponent;
}): Promise<Record<string, unknown>> {
  const { deps } = params.factory;
  const remoteHost = params.factory.resolveRemoteHost
    ? params.factory.resolveRemoteHost(params.viaSsh)
    : parseSshTarget(params.viaSsh);
  const [cfg, env] = await Promise.all([
    loadRemoteConfig(remoteHost, deps.paths.etcDir),
    probeHostEnvironment(remoteHost),
  ]);
  const inspected = await inspectReleaseManifest({
    source: params.source,
    ...(params.version ? { version: params.version } : {}),
    includePrerelease: cfg.release.channel === "prerelease",
    trustedKeys: deps.trustedKeys,
    ...(deps.allowUnsigned !== undefined ? { allowUnsigned: deps.allowUnsigned } : {}),
  });
  const targetFlavor = resolveEffectiveFlavor(
    inspected.manifest,
    params.flavor ?? cfg.release.flavor,
  );
  const components = params.component ? [params.component] : enabledComponentsForConfig(cfg);
  return {
    action: params.action,
    relayed: true,
    host: params.viaSsh,
    remotePlatform: env.platform,
    targetVersion: inspected.manifest.version,
    targetFlavor,
    components,
  };
}

export async function runRemoteRelayInstall(params: {
  factory: ToolContextFactory;
  source: ArtifactSource;
  viaSsh: string;
  version?: string;
  flavor?: ReleaseFlavor;
}): Promise<Record<string, unknown>> {
  const { deps } = params.factory;
  const remoteHost = params.factory.resolveRemoteHost
    ? params.factory.resolveRemoteHost(params.viaSsh)
    : parseSshTarget(params.viaSsh);
  const [cfg, env] = await Promise.all([
    loadRemoteConfig(remoteHost, deps.paths.etcDir),
    probeHostEnvironment(remoteHost),
  ]);
  const version = await resolveTargetVersion(
    params.source,
    params.version,
    cfg.release.channel === "prerelease",
  );
  const relayed = await relayReleaseToRemoteHost({
    upstream: params.source,
    remoteHost,
    version,
    platform: env.platform,
    flavor: params.flavor ?? cfg.release.flavor,
    components: enabledComponentsForConfig(cfg),
    remoteCacheRoot: join(deps.paths.optDir, "shared", "relay"),
    trustedKeys: deps.trustedKeys,
    ...(deps.allowUnsigned !== undefined ? { allowUnsigned: deps.allowUnsigned } : {}),
    includeCli: true,
  });
  const remoteStgBin = join(deps.paths.optDir, "bin", "stg");
  if (relayed.cliAssetName) {
    const stagedCli = join(relayed.remoteVersionCacheDir, relayed.cliAssetName);
    await remoteHost.mkdir(dirname(remoteStgBin), 0o755);
    const installBinRes = await remoteHost.exec("sh", [
      "-c",
      `cp "$1" "$2.tmp" && chmod 0755 "$2.tmp" && mv -f "$2.tmp" "$2"`,
      "sh",
      stagedCli,
      remoteStgBin,
    ]);
    if (installBinRes.exitCode !== 0) {
      throw internalError(
        "remote_cli_install_failed",
        `Failed to install stg CLI on ${params.viaSsh}: ${installBinRes.stderr.trim()}`,
      );
    }
  }
  const res = await remoteHost.exec(
    remoteStgBin,
    [
      "install",
      "--from-bundle",
      relayed.remoteVersionCacheDir,
      "--version",
      relayed.manifest.version,
      "--flavor",
      relayed.flavor,
      "--yes",
      "--json",
    ],
    { env: buildRemoteTrustEnv(deps) },
  );
  if (res.exitCode !== 0) {
    throw internalError(
      "remote_install_failed",
      `Remote install on ${params.viaSsh} exited with code ${res.exitCode}: ${res.stderr.trim() || res.stdout.trim()}`,
    );
  }
  return {
    relayed: true,
    host: params.viaSsh,
    version: relayed.manifest.version,
    flavor: relayed.flavor,
    remoteExitCode: res.exitCode,
    remoteOutput: res.stdout.trim(),
  };
}

export async function runRemoteRelayUpdate(params: {
  factory: ToolContextFactory;
  source: ArtifactSource;
  viaSsh: string;
  version?: string;
  flavor?: ReleaseFlavor;
  component?: ServiceComponent;
  allowSchemaMigration?: boolean;
  skipBackup?: boolean;
}): Promise<Record<string, unknown>> {
  const { deps } = params.factory;
  const remoteHost = params.factory.resolveRemoteHost
    ? params.factory.resolveRemoteHost(params.viaSsh)
    : parseSshTarget(params.viaSsh);
  const [cfg, env] = await Promise.all([
    loadRemoteConfig(remoteHost, deps.paths.etcDir),
    probeHostEnvironment(remoteHost),
  ]);
  const version = await resolveTargetVersion(
    params.source,
    params.version,
    cfg.release.channel === "prerelease",
  );
  const relayed = await relayReleaseToRemoteHost({
    upstream: params.source,
    remoteHost,
    version,
    platform: env.platform,
    flavor: params.flavor ?? cfg.release.flavor,
    components: params.component ? [params.component] : enabledComponentsForConfig(cfg),
    remoteCacheRoot: join(deps.paths.optDir, "shared", "relay"),
    trustedKeys: deps.trustedKeys,
    ...(deps.allowUnsigned !== undefined ? { allowUnsigned: deps.allowUnsigned } : {}),
  });
  const args = [
    "update",
    ...(params.component ? [params.component] : []),
    "--from-bundle",
    relayed.remoteVersionCacheDir,
    "--version",
    relayed.manifest.version,
    "--flavor",
    relayed.flavor,
    ...(params.allowSchemaMigration ? ["--allow-schema-migration"] : []),
    ...(params.skipBackup ? ["--skip-backup"] : []),
    "--yes",
    "--json",
  ];
  const res = await remoteHost.exec(join(deps.paths.optDir, "bin", "stg"), args, {
    env: buildRemoteTrustEnv(deps),
  });
  if (res.exitCode !== 0) {
    throw internalError(
      "remote_update_failed",
      `Remote update on ${params.viaSsh} exited with code ${res.exitCode}: ${res.stderr.trim() || res.stdout.trim()}`,
    );
  }
  return {
    relayed: true,
    host: params.viaSsh,
    version: relayed.manifest.version,
    flavor: relayed.flavor,
    remoteExitCode: res.exitCode,
    remoteOutput: res.stdout.trim(),
  };
}
