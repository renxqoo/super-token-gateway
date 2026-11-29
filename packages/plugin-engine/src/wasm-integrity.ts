import type { PluginRecord } from "@gateway/ledger";
import { createPublicKey, verify, type KeyObject } from "node:crypto";

const publicKeyCache = new Map<string, KeyObject>();

function cachedPublicKey(pem: string): KeyObject {
  const hit = publicKeyCache.get(pem);
  if (hit) return hit;
  if (publicKeyCache.size >= 32) publicKeyCache.clear();
  const key = createPublicKey(pem);
  publicKeyCache.set(pem, key);
  return key;
}

export function verifyPluginSignature(
  digestHex: string,
  signatureBase64: string | null,
  publicKeyPem: string | undefined,
): boolean {
  if (!publicKeyPem) return true;
  if (!signatureBase64) return false;
  try {
    const pub = cachedPublicKey(publicKeyPem);
    return verify(
      null,
      Buffer.from(digestHex, "utf8"),
      pub,
      Buffer.from(signatureBase64, "base64"),
    );
  } catch {
    return false;
  }
}

export function verifyPluginIntegrity(
  plugin: {
    digest: string;
    wasm_bytes: Uint8Array | null;
    signature: string | null;
  },
  publicKeyPem: string | undefined,
): PluginIntegrityResult {
  if (!plugin.wasm_bytes) return { ok: false, reason: "missing_bytes" };
  const actualDigest = new Bun.CryptoHasher("sha256").update(plugin.wasm_bytes).digest("hex");
  if (actualDigest !== plugin.digest) return { ok: false, reason: "digest_mismatch" };
  if (!verifyPluginSignature(plugin.digest, plugin.signature, publicKeyPem)) {
    return { ok: false, reason: "signature_invalid" };
  }
  return { ok: true };
}

type PluginIntegrityResult =
  { ok: true } | { ok: false; reason: "missing_bytes" | "digest_mismatch" | "signature_invalid" };

const integrityByBuffer = new WeakMap<Uint8Array, Map<string, PluginIntegrityResult>>();

export function verifyCachedPluginIntegrity(
  plugin: PluginRecord,
  signingPublicKeyPem: string | undefined,
): PluginIntegrityResult {
  if (!plugin.wasm_bytes) return { ok: false, reason: "missing_bytes" };
  const metaKey = `${plugin.id}:${plugin.digest}:${plugin.signature ?? ""}:${signingPublicKeyPem ?? ""}`;
  let perBuf = integrityByBuffer.get(plugin.wasm_bytes);
  const cached = perBuf?.get(metaKey);
  if (cached) return cached;
  const verified = verifyPluginIntegrity(plugin, signingPublicKeyPem);
  if (!perBuf) {
    perBuf = new Map();
    integrityByBuffer.set(plugin.wasm_bytes, perBuf);
  }
  if (perBuf.size >= 16) perBuf.clear();
  perBuf.set(metaKey, verified);
  return verified;
}
