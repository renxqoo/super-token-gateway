import type { SQL } from "bun";
import { GatewayError } from "@gateway/contracts";
import { maskSecret, recordAuditLog, type AuthUser } from "../auth.ts";
import type { ConsoleConfig } from "../config.ts";
import type { ConsoleDrizzle } from "../db/schema.ts";
import { createSettingsKeyring, openSecrets, sealSecrets } from "./settings-crypto.ts";
import {
  resolveRegistryKey,
  settingDefinitions,
  settingRegistryKeys,
  validateSettingEnablement,
  type SettingConfigMap,
  type SettingRegistryKey,
} from "./settings-schema.ts";

type SettingRow = {
  namespace: string;
  setting_key: string;
  enabled: boolean;
  config_json: Record<string, unknown>;
  secrets_ciphertext: string | null;
  secret_key_id: string | null;
  version: number;
  updated_by: string | null;
  updated_at: Date;
};

export type ResolvedSetting<K extends SettingRegistryKey = SettingRegistryKey> = {
  namespace: string;
  key: string;
  registryKey: K;
  enabled: boolean;
  config: SettingConfigMap[K];
  secrets: Record<string, string>;
  version: number;
  source: "db" | "env_fallback" | "default";
  updatedAt: string | null;
  updatedBy: string | null;
};

export type AdminSettingView = {
  namespace: string;
  key: string;
  title: string;
  description: string;
  enabled: boolean;
  config: Record<string, unknown>;
  secrets: Record<string, { configured: boolean; masked: string }>;
  version: number;
  source: "db" | "env_fallback" | "default";
  updated_at: string | null;
  updated_by: string | null;
  callback_path?: string;
  webhook_path?: string;
};

export type SaveSettingInput = {
  enabled: boolean;
  config: Record<string, unknown>;
  secrets?: Record<string, string | null | undefined> | undefined;
  expected_version?: number | undefined;
};

export type TestSettingDraft = {
  enabled?: boolean | undefined;
  config?: Record<string, unknown> | undefined;
  secrets?: Record<string, string | null | undefined> | undefined;
};

export type SystemSettingsStore = ReturnType<typeof createSystemSettingsStore>;

function aadFor(namespace: string, key: string): string {
  return `console_setting:${namespace}:${key}`;
}

export function createSystemSettingsStore(
  db: SQL,
  orm: ConsoleDrizzle,
  config: ConsoleConfig,
  fetchImpl: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> = fetch,
) {
  const keyring = createSettingsKeyring(
    config.settingsEncryptionKeys ?? config.settingsEncryptionKey,
    config.mail?.encryptionKey ?? config.outboxWebhookToken,
  );
  const cacheTtlMs = 5_000;
  let cachedRows: { expiresAt: number; map: Map<string, SettingRow> } | null = null;

  function invalidateCache(): void {
    cachedRows = null;
  }

  async function loadAllRows(): Promise<Map<string, SettingRow>> {
    const now = Date.now();
    if (cachedRows && cachedRows.expiresAt > now) {
      return cachedRows.map;
    }
    const rows = await db<SettingRow[]>`
      SELECT namespace, setting_key, enabled, config_json, secrets_ciphertext,
             secret_key_id, version, updated_by, updated_at
      FROM public.console_system_settings
    `;
    const map = new Map<string, SettingRow>();
    for (const row of rows) {
      map.set(`${row.namespace}/${row.setting_key}`, row);
    }
    cachedRows = { expiresAt: now + cacheTtlMs, map };
    return map;
  }

  function decodeRow<K extends SettingRegistryKey>(
    registryKey: K,
    row: SettingRow | undefined,
  ): ResolvedSetting<K> {
    const def = settingDefinitions[registryKey];
    if (row) {
      const parsed = def.schema.parse(row.config_json ?? {});
      const secrets = row.secrets_ciphertext
        ? openSecrets(
            row.secrets_ciphertext,
            row.secret_key_id,
            keyring,
            aadFor(def.namespace, def.key),
          )
        : {};
      return {
        namespace: def.namespace,
        key: def.key,
        registryKey,
        enabled: row.enabled,
        config: parsed,
        secrets,
        version: row.version,
        source: "db",
        updatedAt:
          row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at),
        updatedBy: row.updated_by,
      };
    }
    if (registryKey === "mail/provider" && config.mail) {
      return {
        namespace: def.namespace,
        key: def.key,
        registryKey,
        enabled: true,
        config: def.schema.parse({
          driver: "http",
          endpoint_url: config.mail.url,
          from_address: config.mail.from,
          portal_url: config.mail.portalUrl,
          invite_hourly_limit: config.mail.inviteHourlyLimit ?? 1000,
        }),
        secrets: { api_token: config.mail.token },
        version: 0,
        source: "env_fallback",
        updatedAt: null,
        updatedBy: null,
      };
    }
    return {
      namespace: def.namespace,
      key: def.key,
      registryKey,
      enabled: def.defaultEnabled,
      config: def.schema.parse({}),
      secrets: {},
      version: 0,
      source: "default",
      updatedAt: null,
      updatedBy: null,
    };
  }

  function getDefault<K extends SettingRegistryKey>(registryKey: K): ResolvedSetting<K> {
    return decodeRow(registryKey, undefined);
  }

  async function get<K extends SettingRegistryKey>(registryKey: K): Promise<ResolvedSetting<K>> {
    const rows = await loadAllRows();
    return decodeRow(registryKey, rows.get(registryKey));
  }

  function toAdminView<K extends SettingRegistryKey>(
    resolved: ResolvedSetting<K>,
  ): AdminSettingView {
    const def = settingDefinitions[resolved.registryKey];
    const secrets: Record<string, { configured: boolean; masked: string }> = {};
    for (const field of def.secretFields) {
      const val = resolved.secrets[field] ?? "";
      secrets[field] = { configured: val.length > 0, masked: val ? maskSecret(val) : "" };
    }
    return {
      namespace: def.namespace,
      key: def.key,
      title: def.title,
      description: def.description,
      enabled: resolved.enabled,
      config: resolved.config as Record<string, unknown>,
      secrets,
      version: resolved.version,
      source: resolved.source,
      updated_at: resolved.updatedAt,
      updated_by: resolved.updatedBy,
      ...(def.callbackPath ? { callback_path: def.callbackPath } : {}),
      ...(def.webhookPath ? { webhook_path: def.webhookPath } : {}),
    };
  }

  async function listForAdmin(): Promise<AdminSettingView[]> {
    const rows = await loadAllRows();
    return settingRegistryKeys.map((rk) => toAdminView(decodeRow(rk, rows.get(rk))));
  }

  async function getForAdmin(namespace: string, key: string): Promise<AdminSettingView> {
    const rk = resolveRegistryKey(namespace, key);
    return toAdminView(await get(rk));
  }

  async function save(
    namespace: string,
    key: string,
    input: SaveSettingInput,
    actor: AuthUser,
  ): Promise<AdminSettingView> {
    const rk = resolveRegistryKey(namespace, key);
    const def = settingDefinitions[rk];
    const parsedConfig = def.schema.safeParse(input.config);
    if (!parsedConfig.success) {
      const detail = parsedConfig.error.issues
        .map((issue) => `${issue.path.join(".") || "config"}: ${issue.message}`)
        .join("; ");
      throw new GatewayError(400, "validation_error", detail);
    }

    const saved = await db.begin(async (tx) => {
      const [existing] = await tx<SettingRow[]>`
        SELECT namespace, setting_key, enabled, config_json, secrets_ciphertext,
               secret_key_id, version, updated_by, updated_at
        FROM public.console_system_settings
        WHERE namespace = ${def.namespace} AND setting_key = ${def.key}
        FOR UPDATE
      `;
      const currentVersion = existing?.version ?? 0;
      if (input.expected_version !== undefined && input.expected_version !== currentVersion) {
        throw new GatewayError(409, "conflict", "Setting was modified by another administrator");
      }
      const existingSecrets = existing?.secrets_ciphertext
        ? openSecrets(
            existing.secrets_ciphertext,
            existing.secret_key_id,
            keyring,
            aadFor(def.namespace, def.key),
          )
        : {};
      const nextSecrets: Record<string, string> = { ...existingSecrets };
      const changedSecretFields: string[] = [];
      for (const field of def.secretFields) {
        const incoming = input.secrets?.[field];
        if (incoming === undefined) continue;
        if (incoming === null || incoming.trim() === "") {
          if (nextSecrets[field]) changedSecretFields.push(`${field}:CLEARED`);
          delete nextSecrets[field];
        } else {
          nextSecrets[field] = incoming.trim();
          changedSecretFields.push(`${field}:UPDATED`);
        }
      }
      if (input.secrets) {
        for (const extraField of Object.keys(input.secrets)) {
          if (!def.secretFields.includes(extraField)) {
            throw new GatewayError(400, "validation_error", `Unknown secret field: ${extraField}`);
          }
        }
      }

      validateSettingEnablement(rk, input.enabled, parsedConfig.data, nextSecrets);

      if (rk === "auth/policy" || rk === "oauth/github" || rk === "oauth/google") {
        const allOther = await tx<SettingRow[]>`
          SELECT namespace, setting_key, enabled, config_json, secrets_ciphertext,
                 secret_key_id, version, updated_by, updated_at
          FROM public.console_system_settings
          WHERE (namespace = 'auth' AND setting_key = 'policy')
             OR (namespace = 'oauth' AND setting_key IN ('github', 'google'))
        `;
        const byKey = new Map(allOther.map((r) => [`${r.namespace}/${r.setting_key}`, r]));
        const policyCfg =
          rk === "auth/policy"
            ? (parsedConfig.data as SettingConfigMap["auth/policy"])
            : decodeRow("auth/policy", byKey.get("auth/policy")).config;
        const githubOn =
          rk === "oauth/github" ? input.enabled : (byKey.get("oauth/github")?.enabled ?? false);
        const googleOn =
          rk === "oauth/google" ? input.enabled : (byKey.get("oauth/google")?.enabled ?? false);
        if (!policyCfg.password_login_enabled && !githubOn && !googleOn) {
          throw new GatewayError(
            400,
            "validation_error",
            "At least one client sign-in method (password, GitHub, or Google) must remain enabled",
          );
        }
      }

      const hasSecrets = Object.keys(nextSecrets).length > 0;
      const sealed = hasSecrets
        ? sealSecrets(nextSecrets, keyring, aadFor(def.namespace, def.key))
        : null;
      const nextVersion = currentVersion + 1;
      const [row] = await tx<SettingRow[]>`
        INSERT INTO public.console_system_settings (
          namespace, setting_key, enabled, config_json, secrets_ciphertext,
          secret_key_id, version, updated_by, updated_at
        )
        VALUES (
          ${def.namespace}, ${def.key}, ${input.enabled}, ${JSON.stringify(parsedConfig.data)}::text::jsonb,
          ${sealed?.ciphertext ?? null}, ${sealed?.keyId ?? null}, ${nextVersion},
          ${actor.id}, clock_timestamp()
        )
        ON CONFLICT (namespace, setting_key) DO UPDATE SET
          enabled = EXCLUDED.enabled,
          config_json = EXCLUDED.config_json,
          secrets_ciphertext = EXCLUDED.secrets_ciphertext,
          secret_key_id = EXCLUDED.secret_key_id,
          version = EXCLUDED.version,
          updated_by = EXCLUDED.updated_by,
          updated_at = clock_timestamp()
        RETURNING namespace, setting_key, enabled, config_json, secrets_ciphertext,
                  secret_key_id, version, updated_by, updated_at
      `;
      return { row: row!, changedSecretFields };
    });

    invalidateCache();
    await recordAuditLog(orm, {
      actor,
      action: "system_settings.update",
      targetType: "system_setting",
      targetId: rk,
      metadata: {
        enabled: input.enabled,
        version: saved.row.version,
        secrets_changed: saved.changedSecretFields,
      },
    });
    return toAdminView(decodeRow(rk, saved.row));
  }

  async function resolveRuntimeMail(): Promise<{
    url: string;
    token: string;
    from: string;
    portalUrl: string;
    encryptionKey: string;
    inviteHourlyLimit: number;
  } | null> {
    const mailSetting = await get("mail/provider");
    if (!mailSetting.enabled) return null;
    const token = mailSetting.secrets.api_token;
    if (
      !mailSetting.config.endpoint_url ||
      !mailSetting.config.from_address ||
      !mailSetting.config.portal_url ||
      !token
    ) {
      return null;
    }
    const encryptionKey =
      config.mail?.encryptionKey ?? keyring.keys.get(keyring.primaryId)!.toString("hex");
    return {
      url: mailSetting.config.endpoint_url,
      token,
      from: mailSetting.config.from_address,
      portalUrl: mailSetting.config.portal_url.replace(/\/+$/, ""),
      encryptionKey,
      inviteHourlyLimit: mailSetting.config.invite_hourly_limit,
    };
  }

  async function testSetting(
    namespace: string,
    key: string,
    draft: TestSettingDraft | undefined,
    actor: AuthUser,
  ): Promise<{
    ok: boolean;
    latency_ms: number;
    message: string;
    details?: Record<string, unknown>;
  }> {
    const rk = resolveRegistryKey(namespace, key);
    const current = await get(rk);
    const def = settingDefinitions[rk];
    const effectiveConfig = draft?.config
      ? def.schema.parse({ ...(current.config as Record<string, unknown>), ...draft.config })
      : current.config;
    const effectiveSecrets: Record<string, string> = { ...current.secrets };
    for (const field of def.secretFields) {
      const incoming = draft?.secrets?.[field];
      if (typeof incoming === "string" && incoming.trim()) {
        effectiveSecrets[field] = incoming.trim();
      }
    }
    const started = performance.now();
    const elapsed = () => Math.round(performance.now() - started);

    if (rk === "payment/stripe") {
      const cfg = effectiveConfig as SettingConfigMap["payment/stripe"];
      const secretKey = effectiveSecrets.secret_key;
      if (!secretKey)
        return { ok: false, latency_ms: elapsed(), message: "Missing Stripe secret_key" };
      if (cfg.mode === "live" && secretKey.startsWith("sk_test_")) {
        return { ok: false, latency_ms: elapsed(), message: "Live mode cannot use a test key" };
      }
      try {
        const res = await fetchImpl("https://api.stripe.com/v1/balance", {
          headers: { authorization: `Bearer ${secretKey}` },
          signal: AbortSignal.timeout(8_000),
        });
        const ok = res.ok;
        await res.body?.cancel();
        return {
          ok,
          latency_ms: elapsed(),
          message: ok ? "Stripe API credentials verified" : `Stripe returned HTTP ${res.status}`,
          details: { mode: cfg.mode, status: res.status },
        };
      } catch (error) {
        return {
          ok: false,
          latency_ms: elapsed(),
          message: error instanceof Error ? error.message : "Stripe connectivity failed",
        };
      }
    }

    if (rk === "payment/nowpayments") {
      const cfg = effectiveConfig as SettingConfigMap["payment/nowpayments"];
      const apiKey = effectiveSecrets.api_key;
      if (!apiKey)
        return { ok: false, latency_ms: elapsed(), message: "Missing NOWPayments api_key" };
      const base = cfg.sandbox
        ? "https://api-sandbox.nowpayments.io"
        : "https://api.nowpayments.io";
      try {
        const res = await fetchImpl(`${base}/v1/status`, {
          headers: { "x-api-key": apiKey },
          signal: AbortSignal.timeout(8_000),
        });
        const ok = res.ok;
        await res.body?.cancel();
        return {
          ok,
          latency_ms: elapsed(),
          message: ok ? "NOWPayments API reachable" : `NOWPayments returned HTTP ${res.status}`,
        };
      } catch (error) {
        return {
          ok: false,
          latency_ms: elapsed(),
          message: error instanceof Error ? error.message : "NOWPayments connectivity failed",
        };
      }
    }

    if (rk === "oauth/google") {
      const cfg = effectiveConfig as SettingConfigMap["oauth/google"];
      if (!cfg.client_id || !effectiveSecrets.client_secret) {
        return {
          ok: false,
          latency_ms: elapsed(),
          message: "Google client_id and client_secret are required",
        };
      }
      try {
        const res = await fetchImpl(
          "https://accounts.google.com/.well-known/openid-configuration",
          {
            signal: AbortSignal.timeout(8_000),
          },
        );
        const ok = res.ok;
        await res.body?.cancel();
        return {
          ok,
          latency_ms: elapsed(),
          message: ok
            ? "Google OIDC discovery reachable and credentials present"
            : `Discovery returned HTTP ${res.status}`,
        };
      } catch (error) {
        return {
          ok: false,
          latency_ms: elapsed(),
          message: error instanceof Error ? error.message : "Google discovery failed",
        };
      }
    }

    if (rk === "oauth/github") {
      const cfg = effectiveConfig as SettingConfigMap["oauth/github"];
      if (!cfg.client_id || !effectiveSecrets.client_secret) {
        return {
          ok: false,
          latency_ms: elapsed(),
          message: "GitHub client_id and client_secret are required",
        };
      }
      return {
        ok: true,
        latency_ms: elapsed(),
        message: "GitHub OAuth configuration format validated",
        details: { client_id_prefix: cfg.client_id.slice(0, 8) },
      };
    }

    if (rk === "mail/provider") {
      const cfg = effectiveConfig as SettingConfigMap["mail/provider"];
      if (!cfg.endpoint_url || !cfg.from_address || !effectiveSecrets.api_token) {
        return {
          ok: false,
          latency_ms: elapsed(),
          message: "Mail endpoint_url, from_address, and api_token are required",
        };
      }
      try {
        const res = await fetchImpl(cfg.endpoint_url, {
          method: "POST",
          headers: {
            authorization: `Bearer ${effectiveSecrets.api_token}`,
            "content-type": "application/json",
            "idempotency-key": `test-${crypto.randomUUID()}`,
          },
          body: JSON.stringify({
            from: cfg.from_address,
            to: [actor.email],
            subject: "Super Token Gateway mail test",
            text: `Test message triggered by ${actor.email} at ${new Date().toISOString()}`,
          }),
          signal: AbortSignal.timeout(8_000),
        });
        const ok = res.ok;
        await res.body?.cancel();
        return {
          ok,
          latency_ms: elapsed(),
          message: ok
            ? `Test email accepted for ${actor.email}`
            : `Mail relay returned HTTP ${res.status}`,
        };
      } catch (error) {
        return {
          ok: false,
          latency_ms: elapsed(),
          message: error instanceof Error ? error.message : "Mail relay test failed",
        };
      }
    }

    if (rk === "auth/turnstile") {
      const cfg = effectiveConfig as SettingConfigMap["auth/turnstile"];
      const ok = Boolean(cfg.site_key && effectiveSecrets.secret_key);
      return {
        ok,
        latency_ms: elapsed(),
        message: ok
          ? "Turnstile keys configured"
          : "Turnstile site_key and secret_key are required",
      };
    }

    return { ok: true, latency_ms: elapsed(), message: "Configuration is valid" };
  }

  return {
    get,
    getDefault,
    listForAdmin,
    getForAdmin,
    save,
    testSetting,
    resolveRuntimeMail,
    invalidateCache,
    keyring,
  };
}
