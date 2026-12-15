import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { policyError, validationError } from "../errors.ts";
import { generateEd25519KeyPair, sha256Bytes } from "../release/signing.ts";
import type { StgConfig } from "./schema.ts";

export const IMMUTABLE_SECRET_KEYS = new Set<string>([
  "encryption_key",
  "key_pepper",
  "console_mail_encryption_key",
]);

export const stgSecretsSchema = z.strictObject({
  encryption_key: z.string().regex(/^[0-9a-fA-F]{64}$/),
  key_pepper: z.string().min(32),
  console_registration_signing_secret: z.string().regex(/^[0-9a-fA-F]{64}$/),
  outbox_webhook_token: z.string().min(32),
  bootstrap_admin_token: z.string().min(16).optional(),
  plugin_signing_public_key_pem: z.string().min(1),
  postgres_admin_password: z.string().min(1).optional(),
  postgres_gateway_password: z.string().min(16),
  postgres_control_password: z.string().min(16),
  postgres_worker_password: z.string().min(16),
  postgres_audit_password: z.string().min(16),
  postgres_console_password: z.string().min(16),
  redis_password: z.string().optional(),
  gateway_worker_ops_token: z.string().regex(/^[A-Za-z0-9_-]{43,128}$/),
  gateway_console_ops_token: z.string().regex(/^[A-Za-z0-9_-]{43,128}$/),
  gateway_console_catalog_token: z.string().regex(/^[A-Za-z0-9_-]{43,128}$/),
  gateway_console_security_token: z.string().regex(/^[A-Za-z0-9_-]{43,128}$/),
  gateway_console_finance_token: z.string().regex(/^[A-Za-z0-9_-]{43,128}$/),
  gateway_console_auditor_token: z.string().regex(/^[A-Za-z0-9_-]{43,128}$/),
  gateway_console_events_token: z.string().regex(/^[A-Za-z0-9_-]{43,128}$/),
  gateway_cli_token: z.string().regex(/^[A-Za-z0-9_-]{43,128}$/),
  console_mail_token: z.string().optional(),
  console_mail_encryption_key: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/)
    .optional(),
  console_points_payment_token: z.string().min(32).optional(),
});

export type StgSecrets = z.output<typeof stgSecretsSchema>;
export type StgSecretKey = keyof StgSecrets;

function randomHex(bytes: number): string {
  return randomBytes(bytes).toString("hex");
}

function randomBase64Url(bytes: number): string {
  return randomBytes(bytes).toString("base64url");
}

export function generateInitialSecrets(options?: {
  bootstrapAdmin?: boolean;
  postgresAdminPassword?: string;
  redisPassword?: string;
}): { secrets: StgSecrets; pluginSigningPrivateKeyPem: string } {
  const keyPair = generateEd25519KeyPair();
  const secrets = stgSecretsSchema.parse({
    encryption_key: randomHex(32),
    key_pepper: randomHex(32),
    console_registration_signing_secret: randomHex(32),
    outbox_webhook_token: randomBase64Url(36),
    ...(options?.bootstrapAdmin ? { bootstrap_admin_token: randomBase64Url(32) } : {}),
    plugin_signing_public_key_pem: keyPair.publicKeyPem,
    ...(options?.postgresAdminPassword
      ? { postgres_admin_password: options.postgresAdminPassword }
      : {}),
    postgres_gateway_password: randomBase64Url(24),
    postgres_control_password: randomBase64Url(24),
    postgres_worker_password: randomBase64Url(24),
    postgres_audit_password: randomBase64Url(24),
    postgres_console_password: randomBase64Url(24),
    ...(options?.redisPassword ? { redis_password: options.redisPassword } : {}),
    gateway_worker_ops_token: randomBase64Url(48),
    gateway_console_ops_token: randomBase64Url(48),
    gateway_console_catalog_token: randomBase64Url(48),
    gateway_console_security_token: randomBase64Url(48),
    gateway_console_finance_token: randomBase64Url(48),
    gateway_console_auditor_token: randomBase64Url(48),
    gateway_console_events_token: randomBase64Url(48),
    gateway_cli_token: randomBase64Url(48),
  });
  return { secrets, pluginSigningPrivateKeyPem: keyPair.privateKeyPem };
}

export function secretsDirPath(etcDir: string): string {
  return join(etcDir, "secrets");
}

export function secretsFilePath(etcDir: string): string {
  return join(secretsDirPath(etcDir), "secrets.json");
}

async function writeAtomicLocal(filePath: string, content: string, mode: number): Promise<void> {
  const tmpPath = `${filePath}.tmp-${process.pid}-${crypto.randomUUID()}`;
  try {
    await writeFile(tmpPath, content, { mode });
    await chmod(tmpPath, mode);
    await rename(tmpPath, filePath);
  } catch (error) {
    await rm(tmpPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

export async function saveSecrets(
  etcDir: string,
  secrets: StgSecrets,
  pluginSigningPrivateKeyPem?: string,
): Promise<void> {
  const dir = secretsDirPath(etcDir);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700).catch(() => undefined);
  const validated = stgSecretsSchema.parse(secrets);
  const file = secretsFilePath(etcDir);
  await writeAtomicLocal(file, `${JSON.stringify(validated, null, 2)}\n`, 0o600);
  await writeAtomicLocal(
    join(dir, "plugin-signing.pub.pem"),
    validated.plugin_signing_public_key_pem,
    0o644,
  );
  if (pluginSigningPrivateKeyPem) {
    await writeAtomicLocal(join(dir, "plugin-signing.key.pem"), pluginSigningPrivateKeyPem, 0o600);
  }
}

export function validateConfigAndSecretsCompatibility(
  config: StgConfig,
  secrets: StgSecrets,
): Array<{ path: string; message: string }> {
  const issues: Array<{ path: string; message: string }> = [];
  if (config.console.enabled) {
    if (config.console.points_checkout_url && !secrets.console_points_payment_token) {
      issues.push({
        path: "secrets.console_points_payment_token",
        message: "console.points_checkout_url requires secret console_points_payment_token",
      });
    }
    const hasAnyMail = Boolean(
      config.console.mail_url ||
      config.console.mail_from ||
      secrets.console_mail_token ||
      secrets.console_mail_encryption_key,
    );
    if (hasAnyMail) {
      if (!config.console.mail_url) {
        issues.push({
          path: "console.mail_url",
          message: "Console mail requires console.mail_url when mail secrets are set",
        });
      }
      if (!config.console.mail_from) {
        issues.push({
          path: "console.mail_from",
          message: "Console mail requires console.mail_from when mail secrets are set",
        });
      }
      if (!secrets.console_mail_token) {
        issues.push({
          path: "secrets.console_mail_token",
          message: "Console mail requires secret console_mail_token",
        });
      }
      if (!secrets.console_mail_encryption_key) {
        issues.push({
          path: "secrets.console_mail_encryption_key",
          message: "Console mail requires secret console_mail_encryption_key",
        });
      }
      if (config.proxy.tls_mode === "http") {
        issues.push({
          path: "proxy.tls_mode",
          message:
            "Console mail requires an HTTPS CONSOLE_PUBLIC_URL (proxy.tls_mode cannot be http)",
        });
      }
    }
  }
  return issues;
}

export async function loadSecrets(etcDir: string): Promise<StgSecrets> {
  const file = secretsFilePath(etcDir);
  if (!existsSync(file)) {
    throw validationError(
      "secrets_missing",
      `Secrets file not found at ${file}`,
      "Run `stg init` first to generate initial credentials",
    );
  }
  const raw: unknown = JSON.parse(await readFile(file, "utf8"));
  const parsed = stgSecretsSchema.safeParse(raw);
  if (!parsed.success) {
    throw validationError(
      "invalid_secrets",
      `Invalid secrets file: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`,
    );
  }
  return parsed.data;
}

export async function setSecretValue(params: {
  etcDir: string;
  key: string;
  value: string;
  installed: boolean;
  allowDestructiveRotation?: boolean;
}): Promise<{ key: string; updated: boolean; immutableWarning?: string }> {
  const existing = await loadSecrets(params.etcDir);
  if (!(params.key in stgSecretsSchema.shape)) {
    throw validationError(
      "unknown_secret_key",
      `Unknown secret key "${params.key}"`,
      `Valid keys: ${Object.keys(stgSecretsSchema.shape).join(", ")}`,
      "key",
    );
  }
  if (
    params.installed &&
    IMMUTABLE_SECRET_KEYS.has(params.key) &&
    !params.allowDestructiveRotation
  ) {
    throw policyError(
      "immutable_secret_protected",
      `Refusing to overwrite immutable secret "${params.key}" on an installed instance`,
      "Changing ENCRYPTION_KEY breaks decryption of existing channel keys; changing KEY_PEPPER invalidates all customer API keys. Pass --allow-destructive-rotation only for a planned recovery",
    );
  }
  const nextRaw = { ...existing, [params.key]: params.value };
  const parsed = stgSecretsSchema.safeParse(nextRaw);
  if (!parsed.success) {
    throw validationError(
      "invalid_secret_value",
      `Invalid value for "${params.key}": ${parsed.error.issues.map((i) => i.message).join("; ")}`,
      undefined,
      "value",
    );
  }
  await saveSecrets(params.etcDir, parsed.data);
  return {
    key: params.key,
    updated: true,
    ...(IMMUTABLE_SECRET_KEYS.has(params.key)
      ? { immutableWarning: `${params.key} was rotated with explicit override` }
      : {}),
  };
}

export function listSecretSummaries(secrets: StgSecrets): Array<{
  key: string;
  configured: boolean;
  immutable: boolean;
  fingerprint: string | null;
}> {
  const keys = Object.keys(stgSecretsSchema.shape) as StgSecretKey[];
  return keys.map((key) => {
    const val = secrets[key];
    return {
      key,
      configured: typeof val === "string" && val.length > 0,
      immutable: IMMUTABLE_SECRET_KEYS.has(key),
      fingerprint: typeof val === "string" && val.length > 0 ? sha256Bytes(val).slice(0, 12) : null,
    };
  });
}

export type InternalAuthEntry = {
  id: string;
  token_sha256: string;
  roles: string[];
  consumers: string[];
};

export function buildInternalAuthCredentials(secrets: StgSecrets): InternalAuthEntry[] {
  return [
    {
      id: "stg-worker-ops",
      token_sha256: sha256Bytes(secrets.gateway_worker_ops_token),
      roles: ["ops"],
      consumers: [],
    },
    {
      id: "stg-console-ops",
      token_sha256: sha256Bytes(secrets.gateway_console_ops_token),
      roles: ["ops"],
      consumers: [],
    },
    {
      id: "stg-console-catalog",
      token_sha256: sha256Bytes(secrets.gateway_console_catalog_token),
      roles: ["catalog"],
      consumers: [],
    },
    {
      id: "stg-console-security",
      token_sha256: sha256Bytes(secrets.gateway_console_security_token),
      roles: ["security"],
      consumers: [],
    },
    {
      id: "stg-console-finance",
      token_sha256: sha256Bytes(secrets.gateway_console_finance_token),
      roles: ["finance"],
      consumers: [],
    },
    {
      id: "stg-console-auditor",
      token_sha256: sha256Bytes(secrets.gateway_console_auditor_token),
      roles: ["auditor"],
      consumers: [],
    },
    {
      id: "stg-console-events",
      token_sha256: sha256Bytes(secrets.gateway_console_events_token),
      roles: ["events"],
      consumers: ["console_api"],
    },
    {
      id: "stg-cli-observer",
      token_sha256: sha256Bytes(secrets.gateway_cli_token),
      roles: ["ops", "auditor"],
      consumers: [],
    },
  ];
}
