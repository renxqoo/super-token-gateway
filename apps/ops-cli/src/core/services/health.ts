import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { StgConfig } from "../config/schema.ts";
import type { StgSecrets } from "../config/secrets.ts";
import { internalError, validationError } from "../errors.ts";
import type { HostExecutor } from "../host/executor.ts";
import { waitForHttpReady } from "../host/probe.ts";
import { createBillingClient } from "../observe/billing.ts";
import {
  normalizeVersion,
  type ReleaseManifest,
  type ReleasePlatform,
} from "../release/manifest.ts";
import { verifyReleaseMetadataFiles, type TrustedSigningKey } from "../release/signing.ts";
import type { ArtifactSource } from "../release/sources.ts";
import type { DeploymentStore, StgPaths } from "../state/store.ts";

export type ProgressReporter = (state: string, progress?: number) => void;

export type LifecycleRuntimeDeps = {
  host: HostExecutor;
  paths: StgPaths;
  store: DeploymentStore;
  trustedKeys: readonly TrustedSigningKey[];
  cliVersion?: string;
  allowUnsigned?: boolean;
  skipServiceManagement?: boolean;
  skipDatabaseOperations?: boolean;
  platform?: ReleasePlatform;
  healthChecker?: (config: StgConfig, secrets: StgSecrets) => Promise<void>;
};

export async function verifyDeploymentHealth(
  deps: LifecycleRuntimeDeps,
  config: StgConfig,
  secrets: StgSecrets,
): Promise<void> {
  if (deps.healthChecker) await deps.healthChecker(config, secrets);
  else if (!deps.skipServiceManagement) await defaultHealthCheck(deps.host, config, secrets);
}

export async function defaultHealthCheck(
  host: HostExecutor,
  config: StgConfig,
  secrets: StgSecrets,
): Promise<void> {
  if (config.worker.enabled) {
    const workerReady = await waitForHttpReady(
      host,
      `http://127.0.0.1:${config.worker.health_port}/readyz`,
      { timeoutMs: 25_000 },
    );
    if (!workerReady.ready) {
      throw internalError(
        "worker_health_failed",
        `Worker failed /readyz: HTTP ${workerReady.status} ${workerReady.error ?? workerReady.body}`,
      );
    }
  }
  if (config.gateway.enabled) {
    for (let i = 0; i < config.gateway.replicas; i++) {
      const port = config.gateway.port + i * 2;
      const gwReady = await waitForHttpReady(host, `http://127.0.0.1:${port}/readyz`, {
        timeoutMs: 30_000,
      });
      if (!gwReady.ready) {
        throw internalError(
          "gateway_health_failed",
          `Gateway replica ${i + 1} failed /readyz on port ${port}: HTTP ${gwReady.status} ${gwReady.error ?? gwReady.body}`,
        );
      }
    }
    const billing = createBillingClient(host, config, secrets);
    const conservation = await billing.checkConservation();
    if (conservation.ok !== true) {
      throw internalError(
        "conservation_check_failed",
        `Financial conservation check did not report ok=true: ${JSON.stringify(conservation)}`,
      );
    }
  }
  if (config.console.enabled) {
    for (let i = 0; i < config.console.replicas; i++) {
      const port = config.console.port + i * 2;
      const conReady = await waitForHttpReady(host, `http://127.0.0.1:${port}/readyz`, {
        timeoutMs: 30_000,
      });
      if (!conReady.ready) {
        throw internalError(
          "console_health_failed",
          `Console API replica ${i + 1} failed /readyz on port ${port}: HTTP ${conReady.status} ${conReady.error ?? conReady.body}`,
        );
      }
    }
  }
}

export async function resolveTargetVersion(
  source: ArtifactSource,
  requestedVersion?: string,
  includePrerelease = false,
): Promise<string> {
  if (requestedVersion) return normalizeVersion(requestedVersion);
  const releases = await source.listReleases({ includePrerelease });
  const latest = releases[0];
  if (!latest) {
    throw validationError("no_releases_found", "No releases found from configured artifact source");
  }
  return latest.version;
}

export async function inspectReleaseManifest(params: {
  source: ArtifactSource;
  version?: string;
  includePrerelease?: boolean;
  trustedKeys: readonly TrustedSigningKey[];
  allowUnsigned?: boolean;
}): Promise<{ version: string; manifest: ReleaseManifest; verifiedKeyId: string | null }> {
  const version = await resolveTargetVersion(
    params.source,
    params.version,
    params.includePrerelease,
  );
  const tempDir = await mkdtemp(join(tmpdir(), "stg-check-"));
  try {
    const bundle = await params.source.fetchManifestBundle(version, tempDir);
    const verified = await verifyReleaseMetadataFiles({
      ...bundle,
      trustedKeys: params.trustedKeys,
      expectedVersion: version,
      ...(params.allowUnsigned !== undefined ? { allowUnsigned: params.allowUnsigned } : {}),
    });
    return {
      version: verified.manifest.version,
      manifest: verified.manifest,
      verifiedKeyId: verified.verifiedKeyId,
    };
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}
