import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

export type SettingsKeyring = {
  primaryId: string;
  keys: ReadonlyMap<string, Buffer>;
};

export function createSettingsKeyring(rawKeys?: string, fallbackSeed?: string): SettingsKeyring {
  const keys = new Map<string, Buffer>();
  let primaryId = "";
  const entries = (rawKeys ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  for (const entry of entries) {
    const colon = entry.indexOf(":");
    if (colon > 0) {
      const kid = entry.slice(0, colon).trim();
      const hex = entry.slice(colon + 1).trim();
      if (/^[a-zA-Z0-9_-]{1,32}$/.test(kid) && /^[a-f0-9]{64}$/i.test(hex)) {
        keys.set(kid, Buffer.from(hex, "hex"));
        if (!primaryId) primaryId = kid;
      }
    } else if (/^[a-f0-9]{64}$/i.test(entry)) {
      keys.set("v1", Buffer.from(entry, "hex"));
      if (!primaryId) primaryId = "v1";
    }
  }
  if (!primaryId) {
    const derived = createHash("sha256")
      .update(`stg-console-settings:${fallbackSeed ?? "dev-fallback"}`)
      .digest();
    keys.set("derived", derived);
    primaryId = "derived";
  }
  return { primaryId, keys };
}

export function sealSecrets(
  secrets: Record<string, string>,
  keyring: SettingsKeyring,
  aad: string,
): { ciphertext: string; keyId: string } {
  const key = keyring.keys.get(keyring.primaryId);
  if (!key) throw new Error("Primary settings encryption key is unavailable");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(aad, "utf8"));
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(secrets), "utf8"), cipher.final()]);
  return {
    ciphertext: Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64"),
    keyId: keyring.primaryId,
  };
}

export function openSecrets(
  ciphertext: string,
  keyId: string | null,
  keyring: SettingsKeyring,
  aad: string,
): Record<string, string> {
  const candidates: Buffer[] = [];
  if (keyId && keyring.keys.has(keyId)) {
    candidates.push(keyring.keys.get(keyId)!);
  }
  for (const [id, buf] of keyring.keys.entries()) {
    if (id !== keyId) candidates.push(buf);
  }
  const raw = Buffer.from(ciphertext, "base64");
  if (raw.byteLength < 29) throw new Error("Corrupted encrypted settings payload");
  const iv = raw.subarray(0, 12);
  const tag = raw.subarray(12, 28);
  const body = raw.subarray(28);
  for (const key of candidates) {
    try {
      const decipher = createDecipheriv("aes-256-gcm", key, iv);
      decipher.setAAD(Buffer.from(aad, "utf8"));
      decipher.setAuthTag(tag);
      const plain = Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8");
      const parsed = JSON.parse(plain) as Record<string, unknown>;
      const result: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === "string") result[k] = v;
      }
      return result;
    } catch {
      continue;
    }
  }
  throw new Error("Unable to decrypt settings payload with configured keys");
}
