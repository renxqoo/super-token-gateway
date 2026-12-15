import { existsSync } from "node:fs";
import { chmod, cp, mkdir, readdir, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { policyError, validationError } from "../errors.ts";
import type { HostExecutor } from "../host/executor.ts";
import type { ComponentInstallState, StgPaths } from "../state/store.ts";
import {
  normalizeVersion,
  parseReleaseManifest,
  resolveComponentAsset,
  tagForVersion,
  type ReleaseFlavor,
  type ReleaseManifest,
  type ReleasePlatform,
  type ServiceComponent,
} from "./manifest.ts";
import {
  extractTarGzSafely,
  verifyAssetFile,
  verifyReleaseMetadataFiles,
  type TrustedSigningKey,
} from "./signing.ts";
import type { ArtifactSource } from "./sources.ts";

export function releaseDirectoryKey(version: string, flavor: ReleaseFlavor): string {
  return `${tagForVersion(version)}-${flavor}`;
}

export function releaseDirectoryPath(paths: StgPaths, releaseKey: string): string {
  return join(paths.optDir, "releases", releaseKey);
}

export function activeComponentLink(paths: StgPaths, component: ServiceComponent): string {
  return join(paths.optDir, "active", component);
}

export async function stageVerifiedRelease(params: {
  paths: StgPaths;
  source: ArtifactSource;
  version: string;
  platform: ReleasePlatform;
  flavor: ReleaseFlavor;
  components: readonly ServiceComponent[];
  trustedKeys: readonly TrustedSigningKey[];
  allowUnsigned?: boolean;
  onStep?: (message: string, progress?: number) => void;
}): Promise<{
  manifest: ReleaseManifest;
  releaseKey: string;
  releaseDir: string;
  installedComponents: Partial<Record<ServiceComponent, ComponentInstallState>>;
}> {
  const cacheDir = join(params.paths.optDir, "shared", "cache", tagForVersion(params.version));
  await mkdir(cacheDir, { recursive: true });
  params.onStep?.(`Fetching manifest for ${tagForVersion(params.version)}`, 10);
  const meta = await params.source.fetchManifestBundle(params.version, cacheDir);
  const verified = await verifyReleaseMetadataFiles({
    ...meta,
    trustedKeys: params.trustedKeys,
    expectedVersion: params.version,
    ...(params.allowUnsigned !== undefined ? { allowUnsigned: params.allowUnsigned } : {}),
  });

  const manifest = verified.manifest;
  const releaseKey = releaseDirectoryKey(manifest.version, params.flavor);
  const finalDir = releaseDirectoryPath(params.paths, releaseKey);
  const stagingDir = join(
    params.paths.optDir,
    "releases",
    `.staging-${releaseKey}-${process.pid}-${crypto.randomUUID().slice(0, 8)}`,
  );

  await mkdir(join(params.paths.optDir, "releases"), { recursive: true, mode: 0o755 });
  await chmod(params.paths.optDir, 0o755).catch(() => undefined);
  await chmod(join(params.paths.optDir, "releases"), 0o755).catch(() => undefined);
  await mkdir(stagingDir, { recursive: true, mode: 0o755 });
  await chmod(stagingDir, 0o755).catch(() => undefined);
  try {
    await cp(meta.manifestPath, join(stagingDir, "manifest.json"));
    await cp(meta.checksumsPath, join(stagingDir, "checksums.txt"));
    if (existsSync(meta.signaturePath)) {
      await cp(meta.signaturePath, join(stagingDir, "checksums.sig"));
    }

    const installedComponents: Partial<Record<ServiceComponent, ComponentInstallState>> = {};
    for (let i = 0; i < params.components.length; i++) {
      const component = params.components[i]!;
      const existingCompDir = join(finalDir, component);
      const asset = resolveComponentAsset(manifest, component, params.platform, params.flavor);
      const cachedAsset = join(cacheDir, asset.asset);
      const pct = 20 + Math.round(((i + 1) / Math.max(1, params.components.length)) * 60);

      if (existsSync(finalDir) && existsSync(existingCompDir)) {
        const existingCheck = await verifyInstalledReleaseIntegrity({
          paths: params.paths,
          releaseKey,
          requiredComponents: [component],
        });
        if (existingCheck.ok) {
          installedComponents[component] = {
            version: manifest.version,
            flavor: params.flavor,
            digest: manifest.components[component].content_digest,
            releaseKey,
          };
          continue;
        }
      }

      if (!existsSync(cachedAsset)) {
        params.onStep?.(`Downloading ${asset.asset}`, pct);
        await params.source.fetchAsset(manifest.version, asset, cachedAsset);
      }
      params.onStep?.(`Verifying ${asset.asset}`, pct);
      try {
        await verifyAssetFile({
          filePath: cachedAsset,
          assetName: asset.asset,
          expectedSha256: asset.sha256,
          expectedBytes: asset.bytes,
          checksums: verified.checksums,
        });
      } catch {
        await rm(cachedAsset, { force: true }).catch(() => undefined);
        params.onStep?.(`Re-downloading ${asset.asset}`, pct);
        await params.source.fetchAsset(manifest.version, asset, cachedAsset);
        await verifyAssetFile({
          filePath: cachedAsset,
          assetName: asset.asset,
          expectedSha256: asset.sha256,
          expectedBytes: asset.bytes,
          checksums: verified.checksums,
        });
      }
      const compDir = join(stagingDir, component);
      await extractTarGzSafely(cachedAsset, compDir);
      installedComponents[component] = {
        version: manifest.version,
        flavor: params.flavor,
        digest: manifest.components[component].content_digest,
        releaseKey,
      };
    }

    if (existsSync(finalDir)) {
      for (const component of params.components) {
        const stagedComp = join(stagingDir, component);
        if (!existsSync(stagedComp)) continue;
        const destComp = join(finalDir, component);
        if (existsSync(destComp)) {
          await rm(destComp, { recursive: true, force: true });
        }
        await rename(stagedComp, destComp);
      }
      await cp(join(stagingDir, "manifest.json"), join(finalDir, "manifest.json"));
      await cp(join(stagingDir, "checksums.txt"), join(finalDir, "checksums.txt"));
      if (existsSync(join(stagingDir, "checksums.sig"))) {
        await cp(join(stagingDir, "checksums.sig"), join(finalDir, "checksums.sig"));
      }
      await rm(stagingDir, { recursive: true, force: true });
    } else {
      await rename(stagingDir, finalDir);
    }

    return { manifest, releaseKey, releaseDir: finalDir, installedComponents };
  } catch (error) {
    await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}

export async function activateComponentLinks(params: {
  host: HostExecutor;
  paths: StgPaths;
  components: Partial<Record<ServiceComponent, ComponentInstallState>>;
  currentReleaseKey?: string;
  previousReleaseKey?: string;
}): Promise<void> {
  await params.host.mkdir(join(params.paths.optDir, "active"), 0o755);
  for (const [component, state] of Object.entries(params.components) as Array<
    [ServiceComponent, ComponentInstallState | undefined]
  >) {
    if (!state) continue;
    const relTarget = join("..", "releases", state.releaseKey, component);
    await params.host.symlinkAtomic(relTarget, activeComponentLink(params.paths, component));
  }
  if (params.previousReleaseKey) {
    await params.host.symlinkAtomic(
      join("releases", params.previousReleaseKey),
      join(params.paths.optDir, "previous"),
    );
  } else if (
    params.currentReleaseKey &&
    (await params.host.exists(join(params.paths.optDir, "previous")))
  ) {
    await params.host.remove(join(params.paths.optDir, "previous"));
  }
  if (params.currentReleaseKey) {
    await params.host.symlinkAtomic(
      join("releases", params.currentReleaseKey),
      join(params.paths.optDir, "current"),
    );
  }
}

export async function loadReleaseManifestFromDisk(
  paths: StgPaths,
  releaseKey: string,
): Promise<ReleaseManifest | null> {
  const file = join(releaseDirectoryPath(paths, releaseKey), "manifest.json");
  if (!existsSync(file)) return null;
  try {
    return parseReleaseManifest(JSON.parse(await readFile(file, "utf8")));
  } catch {
    return null;
  }
}

export async function verifyInstalledReleaseIntegrity(params: {
  paths: StgPaths;
  releaseKey: string;
  requiredComponents: readonly ServiceComponent[];
  componentReleaseKeys?: Partial<Record<ServiceComponent, string>>;
}): Promise<{ ok: boolean; manifest?: ReleaseManifest; missing: string[] }> {
  const dir = releaseDirectoryPath(params.paths, params.releaseKey);
  const missing: string[] = [];
  if (!existsSync(dir)) return { ok: false, missing: [dir] };
  const manifestFile = join(dir, "manifest.json");
  if (!existsSync(manifestFile)) return { ok: false, missing: ["manifest.json"] };

  let manifest: ReleaseManifest;
  try {
    manifest = parseReleaseManifest(JSON.parse(await readFile(manifestFile, "utf8")));
  } catch {
    return { ok: false, missing: ["manifest.json (corrupted)"] };
  }

  for (const comp of params.requiredComponents) {
    const compReleaseKey = params.componentReleaseKeys?.[comp] ?? params.releaseKey;
    const compDir = join(releaseDirectoryPath(params.paths, compReleaseKey), comp);
    if (!existsSync(compDir)) {
      missing.push(`${compReleaseKey}/${comp}`);
      continue;
    }
    if (comp === "gateway") {
      if (!existsSync(join(compDir, "bin", "stg-gateway"))) {
        missing.push(`${compReleaseKey}/gateway/bin/stg-gateway`);
      }
      const hasNative =
        existsSync(join(compDir, "native", "libstg_plugin_wasmtime.so")) ||
        existsSync(join(compDir, "native", "libstg_plugin_wasmtime.dylib"));
      if (!hasNative) {
        missing.push(`${compReleaseKey}/gateway/native/libstg_plugin_wasmtime`);
      }
      if (!existsSync(join(compDir, "roles.sql"))) {
        missing.push(`${compReleaseKey}/gateway/roles.sql`);
      }
    }
    if (comp === "worker" && !existsSync(join(compDir, "bin", "stg-worker"))) {
      missing.push(`${compReleaseKey}/worker/bin/stg-worker`);
    }
    if (comp === "console-api") {
      if (!existsSync(join(compDir, "bin", "stg-console-api"))) {
        missing.push(`${compReleaseKey}/console-api/bin/stg-console-api`);
      }
      if (!existsSync(join(compDir, "console-roles.sql"))) {
        missing.push(`${compReleaseKey}/console-api/console-roles.sql`);
      }
    }
    if (
      (comp === "front-admin" || comp === "front-client") &&
      !existsSync(join(compDir, "index.html"))
    ) {
      missing.push(`${compReleaseKey}/${comp}/index.html`);
    }
  }

  return { ok: missing.length === 0, manifest, missing };
}

export async function listLocalReleases(paths: StgPaths): Promise<
  Array<{
    releaseKey: string;
    version: string;
    flavor: ReleaseFlavor;
    gatewaySchema: number;
    consoleSchema: number;
    publishedAt: string;
  }>
> {
  const releasesRoot = join(paths.optDir, "releases");
  if (!existsSync(releasesRoot)) return [];
  const entries = await readdir(releasesRoot, { withFileTypes: true });
  const results: Array<{
    releaseKey: string;
    version: string;
    flavor: ReleaseFlavor;
    gatewaySchema: number;
    consoleSchema: number;
    publishedAt: string;
  }> = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith(".staging-")) continue;
    const manifestPath = join(releasesRoot, entry.name, "manifest.json");
    if (!existsSync(manifestPath)) continue;
    try {
      const manifest = parseReleaseManifest(JSON.parse(await readFile(manifestPath, "utf8")));
      const flavor: ReleaseFlavor = entry.name.endsWith("-standard") ? "standard" : "aot";
      results.push({
        releaseKey: entry.name,
        version: manifest.version,
        flavor,
        gatewaySchema: manifest.schemas.gateway.version,
        consoleSchema: manifest.schemas.console.version,
        publishedAt: manifest.published_at,
      });
    } catch {
      continue;
    }
  }
  return results.sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
}

export async function cleanupOldReleases(params: {
  paths: StgPaths;
  keep: number;
  protectedKeys: ReadonlySet<string>;
  dryRun: boolean;
}): Promise<{ removed: string[]; kept: string[]; removedCacheTags: string[] }> {
  if (params.keep < 1) {
    throw validationError("invalid_keep", "keep must be at least 1");
  }
  const all = await listLocalReleases(params.paths);
  const kept: string[] = [];
  const removed: string[] = [];
  const keptTags = new Set<string>();

  for (const item of all) {
    if (params.protectedKeys.has(item.releaseKey) || kept.length < params.keep) {
      kept.push(item.releaseKey);
      keptTags.add(tagForVersion(item.version));
    } else {
      removed.push(item.releaseKey);
      if (!params.dryRun) {
        await rm(releaseDirectoryPath(params.paths, item.releaseKey), {
          recursive: true,
          force: true,
        });
      }
    }
  }

  const removedCacheTags: string[] = [];
  const cacheRoot = join(params.paths.optDir, "shared", "cache");
  if (existsSync(cacheRoot)) {
    const cacheEntries = await readdir(cacheRoot, { withFileTypes: true });
    for (const entry of cacheEntries) {
      if (!entry.isDirectory()) continue;
      if (!keptTags.has(entry.name)) {
        removedCacheTags.push(entry.name);
        if (!params.dryRun) {
          await rm(join(cacheRoot, entry.name), { recursive: true, force: true });
        }
      }
    }
  }

  return { removed, kept, removedCacheTags };
}

export async function findLocalReleaseKey(
  paths: StgPaths,
  versionInput: string,
  preferredFlavor?: ReleaseFlavor,
): Promise<string> {
  const normalized = normalizeVersion(versionInput);
  const local = await listLocalReleases(paths);
  const exactKey = local.find((r) => r.releaseKey === versionInput);
  if (exactKey) return exactKey.releaseKey;
  if (preferredFlavor) {
    const preferred = local.find((r) => r.version === normalized && r.flavor === preferredFlavor);
    if (preferred) return preferred.releaseKey;
  }
  const anyMatch = local.find((r) => r.version === normalized);
  if (anyMatch) return anyMatch.releaseKey;
  throw policyError(
    "release_not_installed",
    `Local release "${versionInput}" is not installed under ${join(paths.optDir, "releases")}`,
    "Run `stg versions` to inspect locally available releases",
  );
}
