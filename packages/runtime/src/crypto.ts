import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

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
export const LEGACY_ONEASTER_PERSONAL_KEY_PATTERN = /^sk-[A-Za-z0-9]{48}$/;
export const LEGACY_ONEASTER_TEAM_KEY_PATTERN =
  /^oatk_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}_[A-Za-z0-9_-]{43}$/;
export const LEGACY_SHA256_VERIFIER_PREFIX = "sha256:";

export function isValidInferenceApiKeyFormat(rawKey: string): boolean {
  return (
    BILLING_ACCOUNT_API_KEY_PATTERN.test(rawKey) ||
    LEGACY_ONEASTER_PERSONAL_KEY_PATTERN.test(rawKey) ||
    LEGACY_ONEASTER_TEAM_KEY_PATTERN.test(rawKey)
  );
}

export function apiKeyVerifierForLookup(rawKey: string, pepper: string): string {
  if (LEGACY_ONEASTER_TEAM_KEY_PATTERN.test(rawKey)) {
    return `${LEGACY_SHA256_VERIFIER_PREFIX}${sha256(rawKey)}`;
  }
  return verifier(rawKey, pepper);
}

export function createKey(): string {
  return `sk_${randomBytes(32).toString("base64url")}`;
}

export function encrypt(secret: string, keyHex: string, context: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(keyHex, "hex"), iv);
  cipher.setAAD(Buffer.from(context));
  const encrypted = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64");
}

export function decrypt(value: string, keyHex: string, context: string): string {
  const data = Buffer.from(value, "base64");
  const cipher = createDecipheriv("aes-256-gcm", Buffer.from(keyHex, "hex"), data.subarray(0, 12));
  cipher.setAAD(Buffer.from(context));
  cipher.setAuthTag(data.subarray(12, 28));
  return Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString("utf8");
}
