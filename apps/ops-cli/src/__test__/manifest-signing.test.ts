import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  assertSafeArchiveEntryPath,
  checkForwardSchemaCompatibility,
  checkRollbackSchemaCompatibility,
  createDirectGitHubSource,
  createOfflineBundleSource,
  createTarGz,
  extractTarGzSafely,
  formatChecksums,
  generateEd25519KeyPair,
  parseReleaseManifest,
  planComponentUpdates,
  resolveComponentAsset,
  resolveEffectiveFlavor,
  sha256Bytes,
  signChecksums,
  verifyAssetFile,
  verifyReleaseMetadataFiles,
  type ReleaseManifest,
} from "../index.ts";

function sampleManifest(overrides?: Partial<ReleaseManifest>): ReleaseManifest {
  const digest = "a".repeat(64);
  return parseReleaseManifest({
    manifest_version: 1,
    version: "1.2.0",
    channel: "stable",
    published_at: "2026-12-15T00:00:00Z",
    git_commit: "2a645d21",
    bun_version: "1.5.0",
    default_flavor: "aot",
    available_flavors: ["aot", "standard"],
    cli_min_version: "0.1.0",
    config_schema_version: 1,
    schemas: {
      gateway: {
        version: 2026121410,
        min_compatible_app_schema: 2026121410,
        requires_stop_write: true,
        migrations_since_previous: [],
      },
      console: {
        version: 2026121401,
        min_compatible_app_schema: 2026121401,
        requires_stop_write: false,
        migrations_since_previous: [],
      },
    },
    contracts: { gateway_console_api_version: 1 },
    components: {
      gateway: {
        content_digest: `sha256:${"1".repeat(64)}`,
        changelog: "Fix long context hold",
        platforms: {
          "linux-amd64": {
            aot: { asset: "gateway-linux-amd64.tar.gz", sha256: digest, bytes: 30_000_000 },
            standard: {
              asset: "gateway-linux-amd64-standard.tar.gz",
              sha256: digest,
              bytes: 65_000_000,
            },
          },
        },
      },
      worker: {
        content_digest: `sha256:${"2".repeat(64)}`,
        changelog: "Optimize reconciliation",
        platforms: {
          "linux-amd64": {
            aot: { asset: "worker-linux-amd64.tar.gz", sha256: digest, bytes: 26_000_000 },
            standard: {
              asset: "worker-linux-amd64-standard.tar.gz",
              sha256: digest,
              bytes: 64_000_000,
            },
          },
        },
      },
      "console-api": {
        content_digest: `sha256:${"3".repeat(64)}`,
        changelog: "Cost query endpoint",
        platforms: {
          "linux-amd64": {
            aot: { asset: "console-api-linux-amd64.tar.gz", sha256: digest, bytes: 25_000_000 },
            standard: {
              asset: "console-api-linux-amd64-standard.tar.gz",
              sha256: digest,
              bytes: 64_000_000,
            },
          },
        },
      },
      "front-admin": {
        content_digest: `sha256:${"4".repeat(64)}`,
        changelog: "Risk view",
        asset: "front-admin.tar.gz",
        sha256: digest,
        bytes: 3_000_000,
      },
      "front-client": {
        content_digest: `sha256:${"5".repeat(64)}`,
        changelog: "No change",
        asset: "front-client.tar.gz",
        sha256: digest,
        bytes: 2_800_000,
      },
      cli: {
        platforms: {
          "linux-amd64": {
            aot: { asset: "stg-linux-amd64", sha256: digest, bytes: 50_000_000 },
            standard: { asset: "stg-linux-amd64-standard", sha256: digest, bytes: 132_000_000 },
          },
        },
      },
    },
    config_changes: { added: [], deprecated: [], breaking: [] },
    signing: { algorithm: "ed25519", key_id: "stg-release-2026-01" },
    ...overrides,
  });
}

describe("release manifest and Ed25519 signing", () => {
  test("defaults to aot flavor and resolves fallback standard assets cleanly", () => {
    const manifest = sampleManifest();
    expect(resolveEffectiveFlavor(manifest)).toBe("aot");
    expect(resolveEffectiveFlavor(manifest, "standard")).toBe("standard");
    expect(resolveComponentAsset(manifest, "gateway", "linux-amd64", "aot").asset).toBe(
      "gateway-linux-amd64.tar.gz",
    );
    expect(resolveComponentAsset(manifest, "gateway", "linux-amd64", "standard").asset).toBe(
      "gateway-linux-amd64-standard.tar.gz",
    );
    expect(resolveComponentAsset(manifest, "front-admin", "linux-amd64", "aot").asset).toBe(
      "front-admin.tar.gz",
    );
  });

  test("rejects unavailable flavor when manifest drops standard after sunset", () => {
    const aotOnly = sampleManifest({ available_flavors: ["aot"], default_flavor: "aot" });
    expect(() => resolveEffectiveFlavor(aotOnly, "standard")).toThrow(
      /flavor_unavailable|does not publish flavor/,
    );
  });

  test("computes incremental component downloads and re-downloads binaries on flavor switch", () => {
    const manifest = sampleManifest();
    const sameFlavor = planComponentUpdates({
      manifest,
      platform: "linux-amd64",
      flavor: "aot",
      enabledComponents: ["gateway", "worker", "front-admin", "front-client"],
      installedFlavor: "aot",
      installedDigests: {
        gateway: `sha256:${"9".repeat(64)}`,
        worker: `sha256:${"2".repeat(64)}`,
        "front-admin": `sha256:${"4".repeat(64)}`,
        "front-client": `sha256:${"5".repeat(64)}`,
      },
    });
    expect(sameFlavor.items.filter((i) => i.changed).map((i) => i.component)).toEqual(["gateway"]);
    expect(sameFlavor.totalDownloadBytes).toBe(30_000_000);

    const switchedFlavor = planComponentUpdates({
      manifest,
      platform: "linux-amd64",
      flavor: "standard",
      enabledComponents: ["gateway", "worker", "front-admin"],
      installedFlavor: "aot",
      installedDigests: {
        gateway: `sha256:${"1".repeat(64)}`,
        worker: `sha256:${"2".repeat(64)}`,
        "front-admin": `sha256:${"4".repeat(64)}`,
      },
    });
    expect(switchedFlavor.items.filter((i) => i.changed).map((i) => i.component)).toEqual([
      "gateway",
      "worker",
    ]);
    expect(switchedFlavor.totalDownloadBytes).toBe(129_000_000);
  });

  test("verifies signed manifest and rejects tampered checksums, manifest, or asset bytes", async () => {
    const dir = await mkdtemp(join(tmpdir(), "stg-sign-test-"));
    try {
      const keys = generateEd25519KeyPair();
      const assetPath = join(dir, "front-admin.tar.gz");
      const payload = Buffer.from("release-static-bundle-bytes");
      await writeFile(assetPath, payload);
      const assetHash = sha256Bytes(payload);

      const manifest = sampleManifest({
        components: {
          ...sampleManifest().components,
          "front-admin": {
            content_digest: `sha256:${"4".repeat(64)}`,
            changelog: "Risk view",
            asset: "front-admin.tar.gz",
            sha256: assetHash,
            bytes: payload.byteLength,
          },
        },
      });
      const manifestText = `${JSON.stringify(manifest, null, 2)}\n`;
      const manifestPath = join(dir, "manifest.json");
      await writeFile(manifestPath, manifestText);

      const checksumsText = formatChecksums([
        { filename: "manifest.json", sha256: sha256Bytes(manifestText) },
        { filename: "front-admin.tar.gz", sha256: assetHash },
      ]);
      const checksumsPath = join(dir, "checksums.txt");
      await writeFile(checksumsPath, checksumsText);

      const sigPath = join(dir, "checksums.sig");
      await writeFile(
        sigPath,
        signChecksums(checksumsText, keys.privateKeyPem, "stg-release-2026-01"),
      );

      const verified = await verifyReleaseMetadataFiles({
        manifestPath,
        checksumsPath,
        signaturePath: sigPath,
        trustedKeys: [{ keyId: "stg-release-2026-01", publicKeyPem: keys.publicKeyPem }],
      });
      expect(verified.verifiedKeyId).toBe("stg-release-2026-01");
      await verifyAssetFile({
        filePath: assetPath,
        assetName: "front-admin.tar.gz",
        expectedSha256: assetHash,
        expectedBytes: payload.byteLength,
        checksums: verified.checksums,
      });

      const wrongKey = generateEd25519KeyPair();
      await expect(
        verifyReleaseMetadataFiles({
          manifestPath,
          checksumsPath,
          signaturePath: sigPath,
          trustedKeys: [{ keyId: "stg-release-2026-01", publicKeyPem: wrongKey.publicKeyPem }],
        }),
      ).rejects.toThrow(/verification failed/);

      await writeFile(assetPath, Buffer.from("tampered-bytes"));
      await expect(
        verifyAssetFile({
          filePath: assetPath,
          assetName: "front-admin.tar.gz",
          expectedSha256: assetHash,
          expectedBytes: payload.byteLength,
          checksums: verified.checksums,
        }),
      ).rejects.toThrow(/SHA-256 mismatch/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("enforces forward and rollback schema compatibility boundaries", () => {
    const target = sampleManifest();
    const same = checkForwardSchemaCompatibility(
      { gatewaySchema: 2026121410, consoleSchema: 2026121401 },
      target,
      { includeGateway: true, includeConsole: true },
    );
    expect(same.compatible).toBe(true);
    expect(same.requiresMigration).toBe(false);

    const ahead = checkForwardSchemaCompatibility(
      { gatewaySchema: 2026121499, consoleSchema: 2026121401 },
      target,
      { includeGateway: true, includeConsole: true },
    );
    expect(ahead.compatible).toBe(false);

    const rollbackBlocked = checkRollbackSchemaCompatibility(
      { gatewaySchema: 2026121499, consoleSchema: 2026121401 },
      target,
      { includeGateway: true, includeConsole: true },
    );
    expect(rollbackBlocked.compatible).toBe(false);
    expect(rollbackBlocked.reason).toContain("cannot be downgraded");
  });

  test("blocks archive path traversal and extracts safe tarballs", async () => {
    expect(() => assertSafeArchiveEntryPath("../etc/passwd", "/opt/stg/releases/v1")).toThrow(
      /escapes root/,
    );
    expect(() => assertSafeArchiveEntryPath("/etc/passwd", "/opt/stg/releases/v1")).toThrow(
      /Unsafe archive path/,
    );

    const dir = await mkdtemp(join(tmpdir(), "stg-tar-test-"));
    try {
      const src = join(dir, "src");
      const dest = join(dir, "dest");
      await Bun.write(join(src, "bin", "hello.txt"), "safe");
      const archive = join(dir, "pkg.tar.gz");
      await createTarGz(src, archive);
      const entries = await extractTarGzSafely(archive, dest);
      expect(entries.some((e) => e.includes("hello.txt"))).toBe(true);
      expect(await Bun.file(join(dest, "bin", "hello.txt")).text()).toBe("safe");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("symptom: verifyReleaseMetadataFiles parses untrusted manifest.json before verifying checksums.sig", async () => {
    const dir = await mkdtemp(join(tmpdir(), "stg-sig-order-"));
    try {
      const keys = generateEd25519KeyPair();
      const manifestPath = join(dir, "manifest.json");
      const checksumsPath = join(dir, "checksums.txt");
      const sigPath = join(dir, "checksums.sig");
      await writeFile(manifestPath, "{not-valid-json");
      await writeFile(checksumsPath, `${"a".repeat(64)}  manifest.json\n`);
      await writeFile(sigPath, "key_id=stg-release-2026-01\nalgorithm=ed25519\nsignature=AAAA\n");

      await expect(
        verifyReleaseMetadataFiles({
          manifestPath,
          checksumsPath,
          signaturePath: sigPath,
          trustedKeys: [{ keyId: "stg-release-2026-01", publicKeyPem: keys.publicKeyPem }],
        }),
      ).rejects.toThrow(/verification failed/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("symptom: createDirectGitHubSource leaks GITHUB_TOKEN to custom mirror_url", async () => {
    const seenHeaders: Array<Record<string, string>> = [];
    const fakeFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const h = new Headers(init?.headers);
      const record: Record<string, string> = {};
      h.forEach((v, k) => {
        record[k] = v;
      });
      seenHeaders.push(record);
      return Response.json([
        { version: "1.2.0", tag: "v1.2.0", prerelease: false, publishedAt: "2026-12-15T00:00:00Z" },
      ]);
    }) as typeof fetch;

    const mirrorSource = createDirectGitHubSource({
      repo: "renxqoo/super-token-gateway",
      token: "ghp_super_secret_token",
      mirrorUrl: "https://mirror.corp.internal/stg",
      fetchImpl: fakeFetch,
    });
    const releases = await mirrorSource.listReleases();
    expect(releases).toHaveLength(1);
    expect(seenHeaders[0]?.authorization).toBeUndefined();
  });

  test("symptom: extractTarGzSafely permits symlinks and createOfflineBundleSource leaks temp directory", async () => {
    const dir = await mkdtemp(join(tmpdir(), "stg-tar-sym-"));
    try {
      const src = join(dir, "src");
      await mkdir(src, { recursive: true });
      await symlink("/etc/passwd", join(src, "evil-link"));
      const symArchive = join(dir, "sym.tar.gz");
      const proc = Bun.spawn(["tar", "-czf", symArchive, "-C", src, "."], {
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(await proc.exited).toBe(0);

      await expect(extractTarGzSafely(symArchive, join(dir, "out"))).rejects.toThrow(
        /Only regular files and directories/,
      );

      const cleanSrc = join(dir, "clean-src");
      await mkdir(cleanSrc, { recursive: true });
      const manifest = sampleManifest();
      await writeFile(join(cleanSrc, "manifest.json"), JSON.stringify(manifest));
      const cleanArchive = join(dir, "clean.tar.gz");
      await createTarGz(cleanSrc, cleanArchive);

      const beforeDirs = new Set(
        (await readdir(tmpdir())).filter((name) => name.startsWith("stg-offline-")),
      );
      const offline = createOfflineBundleSource(cleanArchive);
      const listed = await offline.listReleases();
      expect(listed[0]?.version).toBe("1.2.0");
      const createdDirs = (await readdir(tmpdir())).filter(
        (name) => name.startsWith("stg-offline-") && !beforeDirs.has(name),
      );
      expect(createdDirs.length).toBeGreaterThanOrEqual(1);
      await offline.close?.();
      for (const created of createdDirs) {
        expect(existsSync(join(tmpdir(), created))).toBe(false);
      }
      expect(existsSync(cleanArchive)).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
