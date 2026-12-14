import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { apiError, networkError, policyError, validationError } from "../errors.ts";
import type { HostExecutor } from "../host/executor.ts";
import {
  compareVersions,
  normalizeVersion,
  parseReleaseManifest,
  resolveCliAsset,
  resolveComponentAsset,
  resolveEffectiveFlavor,
  serviceComponents,
  tagForVersion,
  type ReleaseAsset,
  type ReleaseFlavor,
  type ReleaseManifest,
  type ReleasePlatform,
  type ServiceComponent,
} from "./manifest.ts";
import {
  createTarGz,
  extractTarGzSafely,
  verifyAssetFile,
  verifyReleaseMetadataFiles,
  type TrustedSigningKey,
} from "./signing.ts";

export type ReleaseSummary = {
  version: string;
  tag: string;
  prerelease: boolean;
  publishedAt: string;
};

export interface ArtifactSource {
  readonly mode: "direct" | "offline";
  listReleases(options?: { includePrerelease?: boolean }): Promise<readonly ReleaseSummary[]>;
  fetchManifestBundle(
    version: string,
    destDir: string,
  ): Promise<{ manifestPath: string; checksumsPath: string; signaturePath: string }>;
  fetchAsset(version: string, asset: ReleaseAsset, destPath: string): Promise<void>;
  close?(): Promise<void>;
}

export type DirectGitHubSourceOptions = {
  repo: string;
  token?: string;
  mirrorUrl?: string;
  fetchImpl?: typeof fetch;
};

type GitHubReleaseApiRecord = {
  tag_name: string;
  draft?: boolean;
  prerelease?: boolean;
  published_at?: string;
  assets?: Array<{ name: string; browser_download_url: string; url: string }>;
};

export async function resolveLocalGitHubToken(explicitToken?: string): Promise<string | undefined> {
  if (explicitToken) return explicitToken;
  const fromEnv = process.env.STG_GITHUB_TOKEN || process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  if (fromEnv) return fromEnv;
  try {
    const proc = Bun.spawn(["gh", "auth", "token"], { stdout: "pipe", stderr: "pipe" });
    const [stdout, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    if (code === 0 && stdout.trim()) return stdout.trim();
  } catch {
    return undefined;
  }
  return undefined;
}

export function createDirectGitHubSource(options: DirectGitHubSourceOptions): ArtifactSource {
  const fetchImpl = options.fetchImpl ?? fetch;
  const apiBase = `https://api.github.com/repos/${options.repo}`;
  const mirrorBase = options.mirrorUrl?.replace(/\/+$/, "");
  const releaseCache = new Map<string, Promise<GitHubReleaseApiRecord>>();

  function headers(accept = "application/vnd.github+json"): Record<string, string> {
    return {
      accept,
      "user-agent": "stg-cli",
      ...(!mirrorBase && options.token ? { authorization: `Bearer ${options.token}` } : {}),
    };
  }

  async function downloadToFile(
    url: string,
    destPath: string,
    accept: string,
    allowNotFound = false,
  ): Promise<boolean> {
    let res: Response;
    try {
      res = await fetchImpl(url, {
        headers: headers(accept),
        redirect: "follow",
        signal: AbortSignal.timeout(180_000),
      });
    } catch (error) {
      throw networkError(
        "download_failed",
        `Failed to fetch ${url}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (allowNotFound && res.status === 404) {
      await res.body?.cancel().catch(() => undefined);
      return false;
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw apiError(
        "release_download_http_error",
        `HTTP ${res.status} downloading ${url}`,
        res.status,
      );
    }
    await mkdir(resolve(destPath, ".."), { recursive: true });
    const bytes = new Uint8Array(await res.arrayBuffer());
    const tmpPath = `${destPath}.dl-${process.pid}-${crypto.randomUUID()}`;
    try {
      await writeFile(tmpPath, bytes);
      await rename(tmpPath, destPath);
    } catch (error) {
      await rm(tmpPath, { force: true }).catch(() => undefined);
      throw error;
    }
    return true;
  }

  async function loadReleaseByTag(tag: string): Promise<GitHubReleaseApiRecord> {
    let pending = releaseCache.get(tag);
    if (!pending) {
      pending = (async () => {
        const metaRes = await fetchImpl(`${apiBase}/releases/tags/${encodeURIComponent(tag)}`, {
          headers: headers(),
          signal: AbortSignal.timeout(20_000),
        });
        if (!metaRes.ok) {
          throw apiError(
            "release_not_found",
            `GitHub release ${tag} not found or inaccessible (HTTP ${metaRes.status})`,
            metaRes.status,
          );
        }
        return (await metaRes.json()) as GitHubReleaseApiRecord;
      })();
      releaseCache.set(tag, pending);
    }
    try {
      return await pending;
    } catch (error) {
      releaseCache.delete(tag);
      throw error;
    }
  }

  async function resolveAssetUrl(
    version: string,
    filename: string,
    optional = false,
  ): Promise<{ url: string; accept: string } | null> {
    const tag = tagForVersion(version);
    if (mirrorBase) {
      return { url: `${mirrorBase}/${tag}/${filename}`, accept: "application/octet-stream" };
    }
    if (!options.token) {
      return {
        url: `https://github.com/${options.repo}/releases/download/${tag}/${filename}`,
        accept: "application/octet-stream",
      };
    }
    const release = await loadReleaseByTag(tag);
    const found = release.assets?.find((a) => a.name === filename);
    if (!found) {
      if (optional) return null;
      throw apiError("asset_not_found", `Asset "${filename}" not found in release ${tag}`, 404);
    }
    return { url: found.url, accept: "application/octet-stream" };
  }

  return {
    mode: "direct",
    async listReleases(opts) {
      if (mirrorBase) {
        const res = await fetchImpl(`${mirrorBase}/index.json`, {
          headers: headers("application/json"),
          signal: AbortSignal.timeout(15_000),
        });
        if (!res.ok) {
          throw apiError(
            "mirror_index_failed",
            `Mirror index returned HTTP ${res.status}`,
            res.status,
          );
        }
        const rows = (await res.json()) as ReleaseSummary[];
        return rows
          .filter((r) => opts?.includePrerelease || !r.prerelease)
          .sort((a, b) => compareVersions(b.version, a.version));
      }
      const res = await fetchImpl(`${apiBase}/releases?per_page=30`, {
        headers: headers(),
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) {
        throw apiError(
          "github_releases_failed",
          `Failed to list GitHub releases for ${options.repo} (HTTP ${res.status})`,
          res.status,
          options.token
            ? undefined
            : "Set GITHUB_TOKEN or authenticate with gh auth login for private repositories",
        );
      }
      const list = (await res.json()) as GitHubReleaseApiRecord[];
      return list
        .filter((r) => !r.draft && (opts?.includePrerelease || !r.prerelease))
        .map((r) => ({
          version: normalizeVersion(r.tag_name),
          tag: r.tag_name,
          prerelease: Boolean(r.prerelease),
          publishedAt: r.published_at ?? "",
        }))
        .filter((r) => /^[0-9]+\.[0-9]+\.[0-9]+/.test(r.version))
        .sort((a, b) => compareVersions(b.version, a.version));
    },
    async fetchManifestBundle(version, destDir) {
      await mkdir(destDir, { recursive: true });
      const manifestPath = join(destDir, "manifest.json");
      const checksumsPath = join(destDir, "checksums.txt");
      const signaturePath = join(destDir, "checksums.sig");
      for (const [name, target, optional] of [
        ["manifest.json", manifestPath, false],
        ["checksums.txt", checksumsPath, false],
        ["checksums.sig", signaturePath, true],
      ] as const) {
        const resolved = await resolveAssetUrl(version, name, optional);
        if (!resolved) continue;
        await downloadToFile(resolved.url, target, resolved.accept, optional);
      }
      return { manifestPath, checksumsPath, signaturePath };
    },
    async fetchAsset(version, asset, destPath) {
      const resolved = await resolveAssetUrl(version, asset.asset, false);
      await downloadToFile(resolved!.url, destPath, resolved!.accept);
    },
  };
}

export function createOfflineBundleSource(bundleOrDirPath: string): ArtifactSource {
  let extractedDir: string | undefined;
  let ownsExtractedDir = false;

  async function resolveBundleDir(): Promise<string> {
    if (extractedDir && existsSync(extractedDir)) return extractedDir;
    const abs = resolve(bundleOrDirPath);
    if (!existsSync(abs)) {
      throw validationError(
        "offline_bundle_missing",
        `Offline bundle or directory not found: ${abs}`,
      );
    }
    const info = await stat(abs);
    if (info.isDirectory()) {
      extractedDir = abs;
      ownsExtractedDir = false;
      return abs;
    }
    const temp = await mkdtemp(join(tmpdir(), "stg-offline-"));
    try {
      await extractTarGzSafely(abs, temp);
    } catch (error) {
      await rm(temp, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
    extractedDir = temp;
    ownsExtractedDir = true;
    return temp;
  }

  async function resolveVersionDir(root: string, version: string): Promise<string> {
    const normalized = normalizeVersion(version);
    const tagged = join(root, tagForVersion(normalized));
    if (existsSync(join(tagged, "manifest.json"))) return tagged;
    const rootManifest = join(root, "manifest.json");
    if (existsSync(rootManifest)) {
      const parsed = parseReleaseManifest(await Bun.file(rootManifest).json());
      if (parsed.version !== normalized) {
        throw policyError(
          "offline_version_mismatch",
          `Offline bundle contains v${parsed.version}, not requested v${normalized}`,
        );
      }
      return root;
    }
    throw validationError(
      "offline_version_missing",
      `Version v${normalized} not found in offline bundle ${bundleOrDirPath}`,
    );
  }

  return {
    mode: "offline",
    async listReleases(opts) {
      const dir = await resolveBundleDir();
      const manifestFile = join(dir, "manifest.json");
      if (!existsSync(manifestFile)) {
        const entries = await readdir(dir, { withFileTypes: true });
        const summaries: ReleaseSummary[] = [];
        for (const entry of entries) {
          if (!entry.isDirectory()) continue;
          const nested = join(dir, entry.name, "manifest.json");
          if (!existsSync(nested)) continue;
          const parsed = parseReleaseManifest(await Bun.file(nested).json());
          summaries.push({
            version: parsed.version,
            tag: tagForVersion(parsed.version),
            prerelease: parsed.channel === "prerelease",
            publishedAt: parsed.published_at,
          });
        }
        return summaries
          .filter((r) => opts?.includePrerelease || !r.prerelease)
          .sort((a, b) => compareVersions(b.version, a.version));
      }
      const parsed = parseReleaseManifest(await Bun.file(manifestFile).json());
      const entry: ReleaseSummary = {
        version: parsed.version,
        tag: tagForVersion(parsed.version),
        prerelease: parsed.channel === "prerelease",
        publishedAt: parsed.published_at,
      };
      return opts?.includePrerelease || !entry.prerelease ? [entry] : [];
    },
    async fetchManifestBundle(version, destDir) {
      const root = await resolveBundleDir();
      const versionDir = await resolveVersionDir(root, version);
      await mkdir(destDir, { recursive: true });
      const manifestPath = join(destDir, "manifest.json");
      const checksumsPath = join(destDir, "checksums.txt");
      const signaturePath = join(destDir, "checksums.sig");
      const srcManifest = join(versionDir, "manifest.json");
      const srcChecksums = join(versionDir, "checksums.txt");
      const srcSig = join(versionDir, "checksums.sig");
      if (resolve(srcManifest) !== resolve(manifestPath)) {
        await copyFile(srcManifest, manifestPath);
      }
      if (resolve(srcChecksums) !== resolve(checksumsPath)) {
        await copyFile(srcChecksums, checksumsPath);
      }
      if (existsSync(srcSig) && resolve(srcSig) !== resolve(signaturePath)) {
        await copyFile(srcSig, signaturePath);
      }
      return { manifestPath, checksumsPath, signaturePath };
    },
    async fetchAsset(version, asset, destPath) {
      const root = await resolveBundleDir();
      const versionDir = await resolveVersionDir(root, version);
      const src = join(versionDir, asset.asset);
      if (!existsSync(src)) {
        throw validationError(
          "offline_asset_missing",
          `Asset "${asset.asset}" is missing from offline bundle ${bundleOrDirPath}`,
        );
      }
      await mkdir(resolve(destPath, ".."), { recursive: true });
      if (resolve(src) !== resolve(destPath)) {
        await copyFile(src, destPath);
      }
    },
    async close() {
      if (ownsExtractedDir && extractedDir) {
        const dirToRemove = extractedDir;
        extractedDir = undefined;
        ownsExtractedDir = false;
        await rm(dirToRemove, { recursive: true, force: true });
      }
    },
  };
}

export async function relayReleaseToRemoteHost(params: {
  upstream: ArtifactSource;
  remoteHost: HostExecutor;
  version: string;
  platform: ReleasePlatform;
  flavor?: ReleaseFlavor;
  components: readonly ServiceComponent[];
  remoteCacheRoot: string;
  trustedKeys: readonly TrustedSigningKey[];
  allowUnsigned?: boolean;
  includeCli?: boolean;
}): Promise<{
  remoteVersionCacheDir: string;
  manifest: ReleaseManifest;
  flavor: ReleaseFlavor;
  cliAssetName?: string;
}> {
  const staging = await mkdtemp(join(tmpdir(), "stg-relay-"));
  try {
    const meta = await params.upstream.fetchManifestBundle(params.version, staging);
    const verified = await verifyReleaseMetadataFiles({
      ...meta,
      trustedKeys: params.trustedKeys,
      expectedVersion: params.version,
      ...(params.allowUnsigned !== undefined ? { allowUnsigned: params.allowUnsigned } : {}),
    });
    const flavor = resolveEffectiveFlavor(verified.manifest, params.flavor);
    const remoteVersionCacheDir = join(
      params.remoteCacheRoot,
      tagForVersion(verified.manifest.version),
    );
    await params.remoteHost.mkdir(remoteVersionCacheDir, 0o755);

    for (const file of [
      meta.manifestPath,
      meta.checksumsPath,
      ...(existsSync(meta.signaturePath) ? [meta.signaturePath] : []),
    ]) {
      const name = file.split("/").at(-1)!;
      await params.remoteHost.uploadFile(file, join(remoteVersionCacheDir, name));
    }

    const assetsToPush: ReleaseAsset[] = params.components.map((comp) =>
      resolveComponentAsset(verified.manifest, comp, params.platform, flavor),
    );
    let cliAssetName: string | undefined;
    if (params.includeCli) {
      const cliAsset = resolveCliAsset(verified.manifest, params.platform, flavor);
      cliAssetName = cliAsset.asset;
      assetsToPush.push(cliAsset);
    }

    for (const asset of assetsToPush) {
      const localFile = join(staging, asset.asset);
      await params.upstream.fetchAsset(verified.manifest.version, asset, localFile);
      await verifyAssetFile({
        filePath: localFile,
        assetName: asset.asset,
        expectedSha256: asset.sha256,
        expectedBytes: asset.bytes,
        checksums: verified.checksums,
      });
      await params.remoteHost.uploadFile(localFile, join(remoteVersionCacheDir, asset.asset));
    }

    return {
      remoteVersionCacheDir,
      manifest: verified.manifest,
      flavor,
      ...(cliAssetName ? { cliAssetName } : {}),
    };
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

export async function createOfflineReleaseBundle(params: {
  source: ArtifactSource;
  version: string;
  platform: ReleasePlatform;
  flavor?: ReleaseFlavor;
  components?: readonly ServiceComponent[];
  outputPath: string;
  trustedKeys: readonly TrustedSigningKey[];
  allowUnsigned?: boolean;
  includeCli?: boolean;
}): Promise<{
  outputPath: string;
  version: string;
  flavor: ReleaseFlavor;
  sha256: string;
  bytes: number;
  assets: string[];
}> {
  const staging = await mkdtemp(join(tmpdir(), "stg-bundle-"));
  try {
    const meta = await params.source.fetchManifestBundle(params.version, staging);
    const verified = await verifyReleaseMetadataFiles({
      ...meta,
      trustedKeys: params.trustedKeys,
      expectedVersion: params.version,
      ...(params.allowUnsigned !== undefined ? { allowUnsigned: params.allowUnsigned } : {}),
    });
    const flavor = resolveEffectiveFlavor(verified.manifest, params.flavor);
    const components = params.components ?? serviceComponents;
    const assets: ReleaseAsset[] = components.map((comp) =>
      resolveComponentAsset(verified.manifest, comp, params.platform, flavor),
    );
    if (params.includeCli !== false) {
      assets.push(resolveCliAsset(verified.manifest, params.platform, flavor));
    }
    for (const asset of assets) {
      const localPath = join(staging, asset.asset);
      await params.source.fetchAsset(verified.manifest.version, asset, localPath);
      await verifyAssetFile({
        filePath: localPath,
        assetName: asset.asset,
        expectedSha256: asset.sha256,
        expectedBytes: asset.bytes,
        checksums: verified.checksums,
      });
    }
    const packed = await createTarGz(staging, params.outputPath);
    return {
      outputPath: resolve(params.outputPath),
      version: verified.manifest.version,
      flavor,
      sha256: packed.sha256,
      bytes: packed.bytes,
      assets: assets.map((a) => a.asset),
    };
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
