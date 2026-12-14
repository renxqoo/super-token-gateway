import { supplierWebhookSecretEnvName } from "@gateway/contracts";
import { normalizeAndValidateCidr } from "./auth.ts";
import {
  parseUsageMonitorPolicy,
  usageMonitorIntervalMs,
  type UsageMonitorConfig,
} from "./usage-monitor/policy.ts";

export type GatewayRoleTokens = {
  catalog?: string;
  security?: string;
  finance?: string;
  auditor?: string;
  ops?: string;
  events?: string;
};

export const selfServiceBillingUnits = ["USD", "CNY", "POINTS"] as const;
export type SelfServiceBillingUnit = (typeof selfServiceBillingUnits)[number];

function isSelfServiceBillingUnit(value: string): value is SelfServiceBillingUnit {
  return (selfServiceBillingUnits as readonly string[]).includes(value);
}

export type ConsoleConfig = {
  host: string;
  port: number;
  adminHost: string;
  adminPort: number;
  databaseUrl: string;
  dbMaxConnections: number;
  gatewayInternalUrl: string;
  gatewayPublicUrl: string;
  gatewayTokens: GatewayRoleTokens;
  outboxWebhookToken: string;
  readSupplierWebhookSecret?: (credential: string, source: string) => string | undefined;
  outboxConsumerName: string;
  bootstrapAdminEmail?: string;
  bootstrapAdminToken?: string;
  registrationSigningSecret?: string;
  settingsEncryptionKey?: string;
  settingsEncryptionKeys?: string;
  pointsCheckoutUrl?: string;
  pointsPaymentToken?: string;
  selfServiceBillingUnit: SelfServiceBillingUnit;
  mail?: {
    url: string;
    token: string;
    from: string;
    portalUrl: string;
    encryptionKey: string;
    inviteHourlyLimit?: number;
  };
  trustedProxyCidrs: string[];
  sessionTtlMs: number;
  refreshTtlMs: number;
  reconcileIntervalMs: number;
  outboxPullIntervalMs: number;
  alertEvaluationIntervalMs?: number;
  alertDeliveryIntervalMs: number;
  allowPrivateAlertWebhooks?: boolean;
  usageMonitor?: UsageMonitorConfig;
  clientCorsOrigins: string[];
  adminCorsOrigins: string[];
};

function parseMailConfig(env: Record<string, string | undefined>): ConsoleConfig["mail"] {
  const url = env.CONSOLE_MAIL_URL;
  const token = env.CONSOLE_MAIL_TOKEN;
  const from = env.CONSOLE_MAIL_FROM;
  const portalUrl = env.CONSOLE_PUBLIC_URL;
  const encryptionKey = env.CONSOLE_MAIL_ENCRYPTION_KEY;
  if (!url && !token && !from && !encryptionKey) return undefined;
  if (
    !url ||
    !token ||
    !from ||
    !portalUrl ||
    !encryptionKey ||
    !/^[a-f\d]{64}$/i.test(encryptionKey)
  ) {
    throw new Error(
      "Configure Console mail URL, provider token, sender, public URL and 32-byte encryption key",
    );
  }
  const endpoint = new URL(url);
  const portal = new URL(portalUrl);
  if (
    [endpoint, portal].some(
      (value) => value.protocol !== "https:" || value.username || value.password || value.hash,
    ) ||
    portal.search ||
    portal.pathname !== "/"
  ) {
    throw new Error(
      "Console mail and public URLs must be HTTPS and the public URL must be an origin",
    );
  }
  const inviteHourlyLimit = intEnv(env, "CONSOLE_ENTERPRISE_INVITE_HOURLY_LIMIT", 1000, 1);
  return {
    url: endpoint.href,
    token,
    from,
    portalUrl: portal.origin,
    encryptionKey,
    inviteHourlyLimit,
  };
}

function intEnv(
  env: Record<string, string | undefined>,
  name: string,
  fallback: number,
  min = 0,
): number {
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < min) {
    throw new Error(`${name} must be an integer >= ${min}`);
  }
  return parsed;
}

function parseList(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function loadUsageMonitor(env: Record<string, string | undefined>): UsageMonitorConfig | undefined {
  const raw = env.CONSOLE_USAGE_MONITOR_POLICY;
  const notifications = env.CONSOLE_USAGE_MONITOR_NOTIFICATIONS || "false";
  if (notifications !== "true" && notifications !== "false") {
    throw new Error("CONSOLE_USAGE_MONITOR_NOTIFICATIONS must be true or false");
  }
  if (!raw) {
    if (notifications === "true") {
      throw new Error("CONSOLE_USAGE_MONITOR_NOTIFICATIONS requires CONSOLE_USAGE_MONITOR_POLICY");
    }
    return;
  }
  try {
    return {
      policy: parseUsageMonitorPolicy(JSON.parse(raw)),
      notifications: notifications === "true",
      intervalMs: usageMonitorIntervalMs,
    };
  } catch (error) {
    throw new Error("Invalid CONSOLE_USAGE_MONITOR_POLICY", { cause: error });
  }
}

export function loadConsoleConfigFromEnv(
  env: Record<string, string | undefined> = process.env,
): ConsoleConfig {
  const databaseUrl = env.CONSOLE_DATABASE_URL;
  if (!databaseUrl) throw new Error("CONSOLE_DATABASE_URL is required");
  const gatewayInternalUrl = (env.GATEWAY_INTERNAL_URL ?? "http://127.0.0.1:8081").replace(
    /\/+$/,
    "",
  );
  const gatewayPublicUrl = (env.GATEWAY_PUBLIC_URL ?? "http://127.0.0.1:8080").replace(/\/+$/, "");
  const outboxPullIntervalMs = intEnv(env, "CONSOLE_OUTBOX_PULL_INTERVAL_MS", 0, 0);
  const alertDeliveryIntervalMs = intEnv(env, "CONSOLE_ALERT_DELIVERY_INTERVAL_MS", 5_000, 0);

  const gatewayTokens: GatewayRoleTokens = {
    ...(env.GATEWAY_CATALOG_TOKEN ? { catalog: env.GATEWAY_CATALOG_TOKEN } : {}),
    ...(env.GATEWAY_SECURITY_TOKEN ? { security: env.GATEWAY_SECURITY_TOKEN } : {}),
    ...(env.GATEWAY_FINANCE_TOKEN ? { finance: env.GATEWAY_FINANCE_TOKEN } : {}),
    ...(env.GATEWAY_AUDITOR_TOKEN ? { auditor: env.GATEWAY_AUDITOR_TOKEN } : {}),
    ...(env.GATEWAY_OPS_TOKEN ? { ops: env.GATEWAY_OPS_TOKEN } : {}),
    ...(env.GATEWAY_EVENTS_TOKEN ? { events: env.GATEWAY_EVENTS_TOKEN } : {}),
  };
  if (
    !gatewayTokens.catalog ||
    !gatewayTokens.security ||
    !gatewayTokens.finance ||
    !gatewayTokens.auditor ||
    !gatewayTokens.ops
  ) {
    throw new Error("Provide GATEWAY_{CATALOG,SECURITY,FINANCE,AUDITOR,OPS}_TOKEN credentials");
  }
  if (outboxPullIntervalMs > 0 && !gatewayTokens.events) {
    throw new Error("GATEWAY_EVENTS_TOKEN is required when CONSOLE_OUTBOX_PULL_INTERVAL_MS > 0");
  }
  const outboxWebhookToken = env.OUTBOX_WEBHOOK_TOKEN;
  if (!outboxWebhookToken || outboxWebhookToken.length < 16) {
    throw new Error("OUTBOX_WEBHOOK_TOKEN must be at least 16 characters");
  }
  const bootstrapAdminEmail = env.BOOTSTRAP_ADMIN_EMAIL?.trim().toLowerCase() || undefined;
  const bootstrapAdminToken = env.BOOTSTRAP_ADMIN_TOKEN || undefined;
  if (bootstrapAdminEmail && (!bootstrapAdminToken || bootstrapAdminToken.length < 16)) {
    throw new Error(
      "BOOTSTRAP_ADMIN_TOKEN of at least 16 characters is required when BOOTSTRAP_ADMIN_EMAIL is set",
    );
  }

  const registrationSigningSecret = env.CONSOLE_REGISTRATION_SIGNING_SECRET?.trim() || undefined;
  if (registrationSigningSecret && !/^[a-f0-9]{64}$/i.test(registrationSigningSecret)) {
    throw new Error("CONSOLE_REGISTRATION_SIGNING_SECRET must contain 32 hexadecimal bytes");
  }
  const settingsEncryptionKey = env.CONSOLE_SETTINGS_ENCRYPTION_KEY?.trim() || undefined;
  if (settingsEncryptionKey && !/^[a-f0-9]{64}$/i.test(settingsEncryptionKey)) {
    throw new Error("CONSOLE_SETTINGS_ENCRYPTION_KEY must contain 32 hexadecimal bytes");
  }
  const settingsEncryptionKeys = env.CONSOLE_SETTINGS_ENCRYPTION_KEYS?.trim() || undefined;

  const trustedProxyCidrs: string[] = [];
  for (const rawCidr of parseList(env.CONSOLE_TRUSTED_PROXY_CIDRS)) {
    const normalized = normalizeAndValidateCidr(rawCidr);
    if (!normalized) {
      throw new Error(`Invalid CIDR in CONSOLE_TRUSTED_PROXY_CIDRS: ${rawCidr}`);
    }
    trustedProxyCidrs.push(normalized);
  }

  const usageMonitor = loadUsageMonitor(env);
  const mail = parseMailConfig(env);
  const checkoutValue = env.CONSOLE_POINTS_CHECKOUT_URL?.trim();
  const pointsCheckoutUrl = checkoutValue ? new URL(checkoutValue) : undefined;
  const pointsPaymentToken = env.CONSOLE_POINTS_PAYMENT_TOKEN;
  const selfServiceBillingUnit = env.CONSOLE_SELF_SERVICE_BILLING_UNIT ?? "USD";
  if (!isSelfServiceBillingUnit(selfServiceBillingUnit)) {
    throw new Error("CONSOLE_SELF_SERVICE_BILLING_UNIT must be USD, CNY or POINTS");
  }
  if (
    pointsCheckoutUrl &&
    (pointsCheckoutUrl.protocol !== "https:" ||
      pointsCheckoutUrl.username ||
      pointsCheckoutUrl.password ||
      pointsCheckoutUrl.hash)
  ) {
    throw new Error(
      "CONSOLE_POINTS_CHECKOUT_URL must be an HTTPS URL without credentials or a fragment",
    );
  }
  if (pointsPaymentToken !== undefined && pointsPaymentToken.length < 32) {
    throw new Error("CONSOLE_POINTS_PAYMENT_TOKEN must have at least 32 characters");
  }
  if (pointsCheckoutUrl && !pointsPaymentToken) {
    throw new Error("CONSOLE_POINTS_CHECKOUT_URL requires CONSOLE_POINTS_PAYMENT_TOKEN");
  }
  if (selfServiceBillingUnit === "POINTS" && !pointsCheckoutUrl) {
    throw new Error(
      "CONSOLE_SELF_SERVICE_BILLING_UNIT=POINTS requires CONSOLE_POINTS_CHECKOUT_URL",
    );
  }
  return {
    host: env.CONSOLE_HOST ?? "0.0.0.0",
    port: intEnv(env, "CONSOLE_PORT", 8092, 0),
    adminHost: env.CONSOLE_ADMIN_HOST ?? "127.0.0.1",
    adminPort: intEnv(env, "CONSOLE_ADMIN_PORT", 8093, 0),
    databaseUrl,
    dbMaxConnections: intEnv(env, "CONSOLE_DB_MAX_CONNECTIONS", 16, 2),
    gatewayInternalUrl,
    gatewayPublicUrl,
    gatewayTokens,
    outboxWebhookToken,
    readSupplierWebhookSecret: (credential, source) =>
      env[supplierWebhookSecretEnvName(credential, source)],
    outboxConsumerName: env.OUTBOX_CONSUMER_NAME ?? "console_api",
    ...(bootstrapAdminEmail ? { bootstrapAdminEmail } : {}),
    ...(bootstrapAdminToken ? { bootstrapAdminToken } : {}),
    ...(registrationSigningSecret ? { registrationSigningSecret } : {}),
    ...(settingsEncryptionKey ? { settingsEncryptionKey } : {}),
    ...(settingsEncryptionKeys ? { settingsEncryptionKeys } : {}),
    ...(pointsCheckoutUrl ? { pointsCheckoutUrl: pointsCheckoutUrl.href } : {}),
    ...(pointsPaymentToken ? { pointsPaymentToken } : {}),
    selfServiceBillingUnit,
    ...(mail ? { mail } : {}),
    trustedProxyCidrs,
    sessionTtlMs: intEnv(env, "CONSOLE_SESSION_TTL_MS", 24 * 3_600_000, 60_000),
    refreshTtlMs: intEnv(env, "CONSOLE_REFRESH_TTL_MS", 30 * 24 * 3_600_000, 300_000),
    reconcileIntervalMs: intEnv(env, "CONSOLE_RECONCILE_INTERVAL_MS", 10_000, 0),
    outboxPullIntervalMs,
    alertEvaluationIntervalMs: intEnv(
      env,
      "CONSOLE_ALERT_EVALUATION_INTERVAL_MS",
      alertDeliveryIntervalMs || 5_000,
    ),
    alertDeliveryIntervalMs,
    ...(usageMonitor ? { usageMonitor } : {}),
    clientCorsOrigins: parseList(env.CONSOLE_CLIENT_CORS_ORIGINS),
    adminCorsOrigins: parseList(env.CONSOLE_ADMIN_CORS_ORIGINS),
  };
}
