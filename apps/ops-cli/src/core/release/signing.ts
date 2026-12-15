import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  verify,
} from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, readdir, readFile, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, normalize, relative, resolve } from "node:path";
import { policyError, validationError } from "../errors.ts";
import { normalizeVersion, parseReleaseManifest, type ReleaseManifest } from "./manifest.ts";

export type TrustedSigningKey = {
  keyId: string;
  publicKeyPem: string;
};

export const DEFAULT_TRUSTED_RELEASE_KEYS: readonly TrustedSigningKey[] = [];

export function generateEd25519KeyPair(): { publicKeyPem: string; privateKeyPem: string } {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return {
    publicKeyPem: publicKey.export({ format: "pem", type: "spki" }).toString(),
    privateKeyPem: privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
  };
}

export function sha256Bytes(data: Uint8Array | string): string {
  return createHash("sha256").update(data).digest("hex");
}

export async function sha256File(filePath: string): Promise<{ sha256: string; bytes: number }> {
  const hash = createHash("sha256");
  let bytes = 0;
  for await (const chunk of Bun.file(filePath).stream()) {
    hash.update(chunk);
    bytes += chunk.byteLength;
  }
  return { sha256: hash.digest("hex"), bytes };
}

export function formatChecksums(
  entries: ReadonlyArray<{ filename: string; sha256: string }>,
): string {
  return (
    [...entries]
      .sort((a, b) => a.filename.localeCompare(b.filename))
      .map((entry) => `${entry.sha256}  ${entry.filename}`)
      .join("\n") + "\n"
  );
}

export function parseChecksums(content: string): Map<string, string> {
  const result = new Map<string, string>();
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = /^([a-f0-9]{64})\s{2}(.+)$/.exec(line);
    if (!match) {
      throw validationError("invalid_checksums", `Malformed checksums.txt line: ${line}`);
    }
    const digest = match[1]!;
    const filename = match[2]!;
    if (filename.includes("/") || filename.includes("\\") || filename.includes("..")) {
      throw validationError(
        "invalid_checksums",
        `Unsafe asset filename in checksums.txt: ${filename}`,
      );
    }
    if (result.has(filename)) {
      throw validationError(
        "invalid_checksums",
        `Duplicate filename in checksums.txt: ${filename}`,
      );
    }
    result.set(filename, digest);
  }
  return result;
}

export function signChecksums(checksumsText: string, privateKeyPem: string, keyId: string): string {
  const key = createPrivateKey(privateKeyPem);
  if (key.asymmetricKeyType !== "ed25519") {
    throw validationError("invalid_signing_key", "Release signing private key must be Ed25519");
  }
  const signature = sign(null, Buffer.from(checksumsText, "utf8"), key).toString("base64");
  return `key_id=${keyId}\nalgorithm=ed25519\nsignature=${signature}\n`;
}

export function parseSignatureEnvelope(content: string): {
  keyId: string;
  algorithm: string;
  signatureBase64: string;
} {
  const values = new Map<string, string>();
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) {
      throw validationError("invalid_signature", `Malformed checksums.sig line: ${line}`);
    }
    values.set(line.slice(0, eq).trim(), line.slice(eq + 1).trim());
  }
  const keyId = values.get("key_id");
  const algorithm = values.get("algorithm");
  const signatureBase64 = values.get("signature");
  if (!keyId || algorithm !== "ed25519" || !signatureBase64) {
    throw validationError(
      "invalid_signature",
      "checksums.sig must contain key_id, algorithm=ed25519, and signature",
    );
  }
  return { keyId, algorithm, signatureBase64 };
}

export function verifyChecksumsSignature(params: {
  checksumsText: string;
  signatureText: string;
  trustedKeys: readonly TrustedSigningKey[];
  expectedKeyId?: string;
}): { keyId: string } {
  const envelope = parseSignatureEnvelope(params.signatureText);
  if (params.expectedKeyId && envelope.keyId !== params.expectedKeyId) {
    throw policyError(
      "signature_key_mismatch",
      `Signature key_id "${envelope.keyId}" does not match manifest key_id "${params.expectedKeyId}"`,
    );
  }
  const matched = params.trustedKeys.find((entry) => entry.keyId === envelope.keyId);
  if (!matched) {
    throw policyError(
      "untrusted_signing_key",
      `No trusted release public key registered for key_id "${envelope.keyId}"`,
      "Configure STG_RELEASE_PUBLIC_KEY_PEM or update stg to a version trusting this release key",
    );
  }
  const pubKey = createPublicKey(matched.publicKeyPem);
  if (pubKey.asymmetricKeyType !== "ed25519") {
    throw validationError("invalid_signing_key", "Trusted release public key must be Ed25519");
  }
  const ok = verify(
    null,
    Buffer.from(params.checksumsText, "utf8"),
    pubKey,
    Buffer.from(envelope.signatureBase64, "base64"),
  );
  if (!ok) {
    throw policyError(
      "invalid_signature",
      "Release checksums.sig verification failed: artifact metadata may have been tampered with",
    );
  }
  return { keyId: envelope.keyId };
}

export async function verifyReleaseMetadataFiles(params: {
  manifestPath: string;
  checksumsPath: string;
  signaturePath: string;
  trustedKeys: readonly TrustedSigningKey[];
  allowUnsigned?: boolean;
  expectedVersion?: string;
}): Promise<{
  manifest: ReleaseManifest;
  checksums: Map<string, string>;
  verifiedKeyId: string | null;
}> {
  const checksumsText = await readFile(params.checksumsPath, "utf8");

  let verifiedKeyId: string | null = null;
  if (!params.allowUnsigned) {
    if (!existsSync(params.signaturePath)) {
      throw policyError(
        "missing_signature",
        `Missing required signature file at ${params.signaturePath}`,
      );
    }
    const signatureText = await readFile(params.signaturePath, "utf8");
    const verified = verifyChecksumsSignature({
      checksumsText,
      signatureText,
      trustedKeys: params.trustedKeys,
    });
    verifiedKeyId = verified.keyId;
  }

  const checksums = parseChecksums(checksumsText);
  const expectedManifestHash = checksums.get("manifest.json");
  if (!expectedManifestHash) {
    throw policyError("missing_manifest_checksum", "checksums.txt does not cover manifest.json");
  }

  const manifestText = await readFile(params.manifestPath, "utf8");
  const actualManifestHash = sha256Bytes(manifestText);
  if (actualManifestHash !== expectedManifestHash) {
    throw policyError(
      "manifest_checksum_mismatch",
      `manifest.json SHA-256 mismatch (expected ${expectedManifestHash}, got ${actualManifestHash})`,
    );
  }

  const manifestRaw: unknown = JSON.parse(manifestText);
  const manifest = parseReleaseManifest(manifestRaw);

  if (verifiedKeyId !== null && manifest.signing.key_id !== verifiedKeyId) {
    throw policyError(
      "signature_key_mismatch",
      `Signature key_id "${verifiedKeyId}" does not match manifest key_id "${manifest.signing.key_id}"`,
    );
  }

  if (params.expectedVersion !== undefined) {
    const expected = normalizeVersion(params.expectedVersion);
    if (manifest.version !== expected) {
      throw policyError(
        "manifest_version_mismatch",
        `Verified manifest version v${manifest.version} does not match requested version v${expected}`,
        "Possible version-confusion or downgrade replay; verify release mirror or offline bundle contents",
      );
    }
  }

  return { manifest, checksums, verifiedKeyId };
}

export async function verifyAssetFile(params: {
  filePath: string;
  assetName: string;
  expectedSha256: string;
  expectedBytes?: number;
  checksums: Map<string, string>;
}): Promise<void> {
  const checksumEntry = params.checksums.get(params.assetName);
  if (!checksumEntry) {
    throw policyError(
      "asset_not_in_checksums",
      `Asset "${params.assetName}" is missing from signed checksums.txt`,
    );
  }
  if (checksumEntry !== params.expectedSha256) {
    throw policyError(
      "checksum_manifest_conflict",
      `Asset "${params.assetName}" digest in manifest.json does not match checksums.txt`,
    );
  }
  const actual = await sha256File(params.filePath);
  if (actual.sha256 !== params.expectedSha256) {
    throw policyError(
      "asset_checksum_mismatch",
      `SHA-256 mismatch for "${params.assetName}" (expected ${params.expectedSha256}, got ${actual.sha256})`,
    );
  }
  if (params.expectedBytes !== undefined && actual.bytes !== params.expectedBytes) {
    throw policyError(
      "asset_size_mismatch",
      `Size mismatch for "${params.assetName}" (expected ${params.expectedBytes} bytes, got ${actual.bytes} bytes)`,
    );
  }
}

export function assertSafeArchiveEntryPath(entryPath: string, destDir: string): string {
  const cleaned = entryPath.replace(/^\.\//, "");
  if (
    !cleaned ||
    isAbsolute(cleaned) ||
    cleaned.startsWith("/") ||
    cleaned.includes("\0") ||
    cleaned.includes("\\")
  ) {
    throw policyError("unsafe_archive_entry", `Unsafe archive path: "${entryPath}"`);
  }
  const normalized = normalize(cleaned);
  if (normalized === ".." || normalized.startsWith("../") || normalized.includes("/../")) {
    throw policyError("unsafe_archive_entry", `Archive path escapes root: "${entryPath}"`);
  }
  const root = resolve(destDir);
  const resolved = resolve(root, normalized);
  const rel = relative(root, resolved);
  if (rel.startsWith("..") || isAbsolute(rel)) {
    throw policyError(
      "unsafe_archive_entry",
      `Archive path resolves outside destination: "${entryPath}"`,
    );
  }
  return resolved;
}

export async function extractTarGzSafely(archivePath: string, destDir: string): Promise<string[]> {
  const listProc = Bun.spawn(["tar", "-tzf", archivePath], { stdout: "pipe", stderr: "pipe" });
  const [listOut, listErr, listCode] = await Promise.all([
    new Response(listProc.stdout).text(),
    new Response(listProc.stderr).text(),
    listProc.exited,
  ]);
  if (listCode !== 0) {
    throw validationError(
      "invalid_archive",
      `Failed to inspect archive ${archivePath}: ${listErr.trim()}`,
    );
  }
  const entries = listOut
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && line !== "." && line !== "./");

  for (const entry of entries) {
    assertSafeArchiveEntryPath(entry, destDir);
  }

  const verboseProc = Bun.spawn(["tar", "-tvzf", archivePath], { stdout: "pipe", stderr: "pipe" });
  const [verboseOut, verboseErr, verboseCode] = await Promise.all([
    new Response(verboseProc.stdout).text(),
    new Response(verboseProc.stderr).text(),
    verboseProc.exited,
  ]);
  if (verboseCode !== 0) {
    throw validationError(
      "invalid_archive",
      `Failed to verify archive entry metadata for ${archivePath}: ${verboseErr.trim()}`,
    );
  }
  for (const rawLine of verboseOut.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (!/^[-d][rwx-]{9}[@+]?\s/.test(line)) {
      throw policyError(
        "unsafe_archive_entry_type",
        `Only regular files and directories without special permission bits are permitted in release archives: ${line}`,
      );
    }
  }

  await mkdir(destDir, { recursive: true, mode: 0o755 });
  await chmod(destDir, 0o755).catch(() => undefined);
  const extractProc = Bun.spawn(
    ["tar", "-xzf", archivePath, "--no-same-owner", "--no-same-permissions", "-C", destDir],
    {
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const [extractErr, extractCode] = await Promise.all([
    new Response(extractProc.stderr).text(),
    extractProc.exited,
  ]);
  if (extractCode !== 0) {
    throw validationError(
      "archive_extract_failed",
      `Failed to extract ${archivePath}: ${extractErr.trim()}`,
    );
  }
  await normalizeExtractedPermissions(destDir);
  return entries;
}

async function normalizeExtractedPermissions(dir: string, relPrefix = ""): Promise<void> {
  await chmod(dir, 0o755).catch(() => undefined);
  const items = await readdir(dir, { withFileTypes: true });
  for (const item of items) {
    const full = join(dir, item.name);
    const rel = relPrefix ? `${relPrefix}/${item.name}` : item.name;
    if (item.isDirectory()) {
      await normalizeExtractedPermissions(full, rel);
    } else if (item.isFile()) {
      const info = await stat(full);
      const isExecutable = rel.startsWith("bin/") || (info.mode & 0o100) !== 0;
      await chmod(full, isExecutable ? 0o755 : 0o644).catch(() => undefined);
    }
  }
}

export async function createTarGz(
  sourceDir: string,
  archivePath: string,
): Promise<{ sha256: string; bytes: number }> {
  const info = await stat(sourceDir);
  if (!info.isDirectory()) {
    throw validationError("invalid_source_dir", `Archive source is not a directory: ${sourceDir}`);
  }
  await mkdir(dirname(archivePath), { recursive: true });
  const proc = Bun.spawn(["tar", "-czf", archivePath, "-C", sourceDir, "."], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stderr, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) {
    throw validationError(
      "archive_create_failed",
      `Failed to create ${archivePath}: ${stderr.trim()}`,
    );
  }
  return sha256File(archivePath);
}
