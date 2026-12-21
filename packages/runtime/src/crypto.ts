import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

const HEX_KEY_PATTERN = /^[0-9a-fA-F]{64}$/;
const KEY_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;
const ENVELOPE_VERSION = "v1";
const DEFAULT_LEGACY_KEY_ID = "default";
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;

export type EncryptionKeyring = {
  readonly activeKid: string;
  readonly keys: ReadonlyMap<string, Buffer>;
};

export const sha256 = (value: string | Uint8Array): string =>
  createHash("sha256").update(value).digest("hex");

export function verifier(value: string, pepper: string): string {
  return createHmac("sha256", pepper).update(value).digest("hex");
}

export function secureEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.byteLength === right.byteLength && timingSafeEqual(left, right);
}

export const BILLING_ACCOUNT_API_KEY_LENGTH = 46;
export const BILLING_ACCOUNT_API_KEY_PATTERN = /^sk_[A-Za-z0-9_-]{43}$/;

export function createKey(): string {
  return `sk_${randomBytes(32).toString("base64url")}`;
}

function decodeHexKey(keyHex: string, label: string): Buffer {
  if (!HEX_KEY_PATTERN.test(keyHex)) {
    throw new Error(`Invalid AES-256 hex key for ${label}`);
  }
  return Buffer.from(keyHex, "hex");
}

export function parseEncryptionKeyring(raw: string): EncryptionKeyring {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error("Encryption keyring must not be empty");
  }
  if (!trimmed.includes(":") && !trimmed.includes(",")) {
    const key = decodeHexKey(trimmed, DEFAULT_LEGACY_KEY_ID);
    return {
      activeKid: DEFAULT_LEGACY_KEY_ID,
      keys: new Map([[DEFAULT_LEGACY_KEY_ID, key]]),
    };
  }
  const entries = trimmed.split(",");
  const keys = new Map<string, Buffer>();
  let activeKid: string | undefined;
  for (const rawEntry of entries) {
    const entry = rawEntry.trim();
    if (!entry) {
      throw new Error("Encryption keyring contains an empty entry");
    }
    const colonIndex = entry.indexOf(":");
    if (colonIndex <= 0 || entry.indexOf(":", colonIndex + 1) !== -1) {
      throw new Error("Encryption keyring entry must have format kid:hex");
    }
    const kid = entry.slice(0, colonIndex).trim();
    const keyHex = entry.slice(colonIndex + 1).trim();
    if (!KEY_ID_PATTERN.test(kid)) {
      throw new Error(`Invalid encryption key id: ${kid}`);
    }
    if (keys.has(kid)) {
      throw new Error(`Duplicate encryption key id: ${kid}`);
    }
    keys.set(kid, decodeHexKey(keyHex, kid));
    activeKid ??= kid;
  }
  if (!activeKid) {
    throw new Error("Encryption keyring must define at least one key");
  }
  return { activeKid, keys };
}

function parseVersionedEnvelope(envelope: string): { kid: string; data: Buffer } {
  const firstColon = envelope.indexOf(":");
  if (firstColon <= 0) {
    throw new Error("Invalid versioned encryption envelope");
  }
  const secondColon = envelope.indexOf(":", firstColon + 1);
  if (secondColon <= firstColon + 1 || envelope.indexOf(":", secondColon + 1) !== -1) {
    throw new Error("Invalid versioned encryption envelope");
  }
  const version = envelope.slice(0, firstColon);
  if (version !== ENVELOPE_VERSION) {
    throw new Error(`Unsupported encryption envelope version: ${version}`);
  }
  const kid = envelope.slice(firstColon + 1, secondColon);
  if (!KEY_ID_PATTERN.test(kid)) {
    throw new Error(`Invalid encryption envelope key id: ${kid}`);
  }
  const payload = envelope.slice(secondColon + 1);
  if (payload.length === 0 || payload.length % 4 !== 0 || !BASE64_PATTERN.test(payload)) {
    throw new Error("Invalid encryption envelope payload encoding");
  }
  const data = Buffer.from(payload, "base64");
  if (data.byteLength < IV_LENGTH + AUTH_TAG_LENGTH) {
    throw new Error("Truncated encryption envelope payload");
  }
  return { kid, data };
}

export function envelopeKeyId(envelope: string): string {
  return parseVersionedEnvelope(envelope).kid;
}

export function encryptWithKeyring(
  secret: string,
  keyring: EncryptionKeyring,
  aad: string,
): string {
  if (!KEY_ID_PATTERN.test(keyring.activeKid)) {
    throw new Error(`Invalid active encryption key id: ${keyring.activeKid}`);
  }
  const key = keyring.keys.get(keyring.activeKid);
  if (!key || key.byteLength !== 32) {
    throw new Error(`Active encryption key not found: ${keyring.activeKid}`);
  }
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(`${ENVELOPE_VERSION}:${keyring.activeKid}:${aad}`, "utf8"));
  const encrypted = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  const payload = Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64");
  return `${ENVELOPE_VERSION}:${keyring.activeKid}:${payload}`;
}

export function decryptWithKeyring(
  envelope: string,
  keyring: EncryptionKeyring,
  aad: string,
): string {
  const { kid, data } = parseVersionedEnvelope(envelope);
  const key = keyring.keys.get(kid);
  if (!key || key.byteLength !== 32) {
    throw new Error(`Unknown encryption key id: ${kid}`);
  }
  const iv = data.subarray(0, IV_LENGTH);
  const tag = data.subarray(IV_LENGTH, IV_LENGTH + AUTH_TAG_LENGTH);
  const ciphertext = data.subarray(IV_LENGTH + AUTH_TAG_LENGTH);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAAD(Buffer.from(`${ENVELOPE_VERSION}:${kid}:${aad}`, "utf8"));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}

export function encrypt(secret: string, keyHex: string, context: string): string {
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv("aes-256-gcm", decodeHexKey(keyHex, "encrypt"), iv);
  cipher.setAAD(Buffer.from(context));
  const encrypted = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64");
}

export function decrypt(value: string, keyHex: string, context: string): string {
  const data = Buffer.from(value, "base64");
  if (data.byteLength < IV_LENGTH + AUTH_TAG_LENGTH) {
    throw new Error("Truncated encrypted payload");
  }
  const decipher = createDecipheriv(
    "aes-256-gcm",
    decodeHexKey(keyHex, "decrypt"),
    data.subarray(0, IV_LENGTH),
  );
  decipher.setAAD(Buffer.from(context));
  decipher.setAuthTag(data.subarray(IV_LENGTH, IV_LENGTH + AUTH_TAG_LENGTH));
  return Buffer.concat([
    decipher.update(data.subarray(IV_LENGTH + AUTH_TAG_LENGTH)),
    decipher.final(),
  ]).toString("utf8");
}
