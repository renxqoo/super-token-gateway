import { createHmac } from "node:crypto";
import type {
  AlipayAdapterConfig,
  EpayAdapterConfig,
  StripeAdapterConfig,
  WechatAdapterConfig,
} from "@gateway/payments";
import { parseEncryptionKeyring, validateCidr, type EncryptionKeyring } from "@gateway/runtime";

export type GitHubOAuthConfig = {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly authorizeUrl: string;
  readonly tokenUrl: string;
  readonly userApiUrl: string;
  readonly emailsApiUrl: string;
  readonly redirectUri?: string | undefined;
};

export type GoogleOAuthConfig = {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly authorizeUrl: string;
  readonly tokenUrl: string;
  readonly jwksUrl: string;
  readonly redirectUri?: string | undefined;
};

export type ConsoleOAuthConfig = {
  readonly github?: GitHubOAuthConfig | undefined;
  readonly google?: GoogleOAuthConfig | undefined;
};

export type ConsolePaymentsConfig = {
  readonly stripe?: StripeAdapterConfig | undefined;
  readonly alipay?: AlipayAdapterConfig | undefined;
  readonly wechat?: WechatAdapterConfig | undefined;
  readonly epay?: EpayAdapterConfig | undefined;
};

export type ConsoleConfig = {
  readonly databaseUrl: string;
  readonly redisUrl: string | undefined;
  readonly redisKeyPrefix: string;
  readonly host: string;
  readonly adminHost: string;
  readonly clientPort: number;
  readonly adminPort: number;
  readonly clientOrigins: readonly string[];
  readonly adminOrigins: readonly string[];
  readonly insecureLocalDev: boolean;
  readonly keyPepper: string;
  readonly encryptionKeyring: EncryptionKeyring;
  readonly gatewayBaseUrl: string;
  readonly dbMaxConnections: number;
  readonly sessionTtlSec: number;
  readonly oauthStateTtlSec: number;
  readonly allowPrivateUpstream: boolean;
  readonly allowPrivateAlertWebhooks: boolean;
  readonly privateUpstreamCidrs: readonly string[];
  readonly trustedProxyCidrs: readonly string[];
  readonly alertSigningSecret: string;
  readonly adminBootstrapToken?: string | undefined;
  readonly smtpConfiguredFallback: boolean;
  readonly oauth: ConsoleOAuthConfig;
  readonly payments: ConsolePaymentsConfig;
};

function parseIntInRange(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
  name: string,
): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new RangeError(`${name} must be an integer between ${min} and ${max}`);
  }
  return parsed;
}

function parseBool(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined || raw.trim() === "") return fallback;
  const normalized = raw.trim().toLowerCase();
  if (normalized === "1" || normalized === "true" || normalized === "yes") return true;
  if (normalized === "0" || normalized === "false" || normalized === "no") return false;
  throw new TypeError(`Invalid boolean value: ${raw}`);
}

function parseCsvList(raw: string | undefined): string[] {
  if (!raw || raw.trim() === "") return [];
  return raw
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

export function normalizeOrigin(raw: string, name: string): string {
  const parsed = new URL(raw.trim());
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new TypeError(`${name} must use http or https scheme`);
  }
  return parsed.origin;
}

function parseOrigins(raw: string | undefined, fallback: string, name: string): string[] {
  const items = parseCsvList(raw);
  const values = items.length > 0 ? items : [fallback];
  return [...new Set(values.map((entry) => normalizeOrigin(entry, name)))];
}

function loadOAuthConfig(env: Readonly<Record<string, string | undefined>>): ConsoleOAuthConfig {
  const ghId = env.GITHUB_CLIENT_ID?.trim();
  const ghSecret = env.GITHUB_CLIENT_SECRET?.trim();
  const github: GitHubOAuthConfig | undefined =
    ghId && ghSecret
      ? {
          clientId: ghId,
          clientSecret: ghSecret,
          authorizeUrl:
            env.GITHUB_OAUTH_AUTHORIZE_URL?.trim() || "https://github.com/login/oauth/authorize",
          tokenUrl:
            env.GITHUB_OAUTH_TOKEN_URL?.trim() || "https://github.com/login/oauth/access_token",
          userApiUrl: env.GITHUB_OAUTH_USER_URL?.trim() || "https://api.github.com/user",
          emailsApiUrl: env.GITHUB_OAUTH_EMAILS_URL?.trim() || "https://api.github.com/user/emails",
          redirectUri: env.GITHUB_OAUTH_REDIRECT_URI?.trim() || undefined,
        }
      : undefined;

  const gId = env.GOOGLE_CLIENT_ID?.trim();
  const gSecret = env.GOOGLE_CLIENT_SECRET?.trim();
  const google: GoogleOAuthConfig | undefined =
    gId && gSecret
      ? {
          clientId: gId,
          clientSecret: gSecret,
          authorizeUrl:
            env.GOOGLE_OAUTH_AUTHORIZE_URL?.trim() ||
            "https://accounts.google.com/o/oauth2/v2/auth",
          tokenUrl: env.GOOGLE_OAUTH_TOKEN_URL?.trim() || "https://oauth2.googleapis.com/token",
          jwksUrl:
            env.GOOGLE_OAUTH_JWKS_URL?.trim() || "https://www.googleapis.com/oauth2/v3/certs",
          redirectUri: env.GOOGLE_OAUTH_REDIRECT_URI?.trim() || undefined,
        }
      : undefined;

  return { github, google };
}

function parsePlatformPublicKeys(raw: string | undefined): Record<string, string> {
  if (!raw || raw.trim() === "") return {};
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new TypeError("WECHAT_PLATFORM_PUBLIC_KEYS_JSON must be a JSON object");
  }
  const out: Record<string, string> = {};
  for (const [key, val] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof val === "string" && val.trim()) out[key] = val;
  }
  return out;
}

function loadPaymentsConfig(
  env: Readonly<Record<string, string | undefined>>,
  allowPrivate: boolean,
  privateCidrs: readonly string[],
): ConsolePaymentsConfig {
  const http = { allowPrivate, privateCidrs };
  const stripeKey = env.STRIPE_SECRET_KEY?.trim();
  const stripeWebhook = env.STRIPE_WEBHOOK_SECRET?.trim();
  const stripe: StripeAdapterConfig | undefined =
    stripeKey && stripeWebhook
      ? {
          secretKey: stripeKey,
          webhookSecret: stripeWebhook,
          apiBaseUrl: env.STRIPE_API_BASE_URL?.trim() || undefined,
          returnUrl: env.STRIPE_RETURN_URL?.trim() || undefined,
          cancelUrl: env.STRIPE_CANCEL_URL?.trim() || undefined,
          http,
        }
      : undefined;

  const aliApp = env.ALIPAY_APP_ID?.trim();
  const aliSeller = env.ALIPAY_SELLER_ID?.trim();
  const aliPriv = env.ALIPAY_PRIVATE_KEY_PEM?.trim();
  const aliPub = env.ALIPAY_PUBLIC_KEY_PEM?.trim();
  const alipay: AlipayAdapterConfig | undefined =
    aliApp && aliSeller && aliPriv && aliPub
      ? {
          appId: aliApp,
          sellerId: aliSeller,
          privateKeyPem: aliPriv,
          alipayPublicKeyPem: aliPub,
          gatewayUrl: env.ALIPAY_GATEWAY_URL?.trim() || undefined,
          notifyUrl: env.ALIPAY_NOTIFY_URL?.trim() || undefined,
          returnUrl: env.ALIPAY_RETURN_URL?.trim() || undefined,
          http,
        }
      : undefined;

  const wxApp = env.WECHAT_APP_ID?.trim();
  const wxMch = env.WECHAT_MCH_ID?.trim();
  const wxSerial = env.WECHAT_MERCHANT_SERIAL_NO?.trim();
  const wxPriv = env.WECHAT_MERCHANT_PRIVATE_KEY_PEM?.trim();
  const wxKey = env.WECHAT_API_V3_KEY?.trim();
  const wechat: WechatAdapterConfig | undefined =
    wxApp && wxMch && wxSerial && wxPriv && wxKey
      ? {
          appId: wxApp,
          mchId: wxMch,
          merchantSerialNo: wxSerial,
          merchantPrivateKeyPem: wxPriv,
          apiV3Key: wxKey,
          platformPublicKeys: parsePlatformPublicKeys(env.WECHAT_PLATFORM_PUBLIC_KEYS_JSON),
          apiBaseUrl: env.WECHAT_API_BASE_URL?.trim() || undefined,
          notifyUrl: env.WECHAT_NOTIFY_URL?.trim() || undefined,
          http,
        }
      : undefined;

  const epBase = env.EPAY_API_BASE_URL?.trim();
  const epId = env.EPAY_MERCHANT_ID?.trim();
  const epKey = env.EPAY_MERCHANT_KEY?.trim();
  const epay: EpayAdapterConfig | undefined =
    epBase && epId && epKey
      ? {
          apiBaseUrl: epBase,
          merchantId: epId,
          merchantKey: epKey,
          paymentType: env.EPAY_PAYMENT_TYPE?.trim() || undefined,
          notifyUrl: env.EPAY_NOTIFY_URL?.trim() || undefined,
          returnUrl: env.EPAY_RETURN_URL?.trim() || undefined,
          http,
        }
      : undefined;

  return { stripe, alipay, wechat, epay };
}

export function loadConsoleConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
): ConsoleConfig {
  const databaseUrl = env.DATABASE_URL?.trim();
  if (!databaseUrl) throw new Error("DATABASE_URL is required");
  const keyPepper = env.KEY_PEPPER?.trim();
  if (!keyPepper) throw new Error("KEY_PEPPER is required");
  const rawEncryptionKeys = env.ENCRYPTION_KEYS?.trim() || env.ENCRYPTION_KEY?.trim();
  if (!rawEncryptionKeys) throw new Error("ENCRYPTION_KEYS or ENCRYPTION_KEY is required");

  const clientPort = parseIntInRange(
    env.CONSOLE_CLIENT_PORT ?? env.PORT,
    8092,
    0,
    65535,
    "CONSOLE_CLIENT_PORT",
  );
  const adminPort = parseIntInRange(env.CONSOLE_ADMIN_PORT, 8093, 0, 65535, "CONSOLE_ADMIN_PORT");
  const insecureLocalDev = parseBool(env.INSECURE_LOCAL_DEV, false);
  const allowPrivateUpstream = parseBool(env.ALLOW_PRIVATE_UPSTREAM, false);
  const allowPrivateAlertWebhooks = parseBool(
    env.ALLOW_PRIVATE_ALERT_WEBHOOKS ?? env.ALLOW_PRIVATE_WEBHOOKS,
    false,
  );
  const privateUpstreamCidrs = parseCsvList(env.PRIVATE_UPSTREAM_CIDRS);
  const trustedProxyCidrs = parseCsvList(env.TRUSTED_PROXY_CIDRS).map((entry) =>
    validateCidr(entry),
  );
  const alertSigningSecret =
    env.ALERT_SIGNING_SECRET?.trim() ||
    createHmac("sha256", keyPepper).update("alert-signing-v1").digest("hex");
  const host = env.CONSOLE_HOST?.trim() || env.HOST?.trim() || "0.0.0.0";
  const adminHost = env.CONSOLE_ADMIN_HOST?.trim() || host;

  const clientOrigins = parseOrigins(
    env.CLIENT_ORIGIN,
    `http://127.0.0.1:${clientPort || 8092}`,
    "CLIENT_ORIGIN",
  );
  const adminOrigins = parseOrigins(
    env.ADMIN_ORIGIN,
    `http://127.0.0.1:${adminPort || 8093}`,
    "ADMIN_ORIGIN",
  );

  return {
    databaseUrl,
    redisUrl: env.REDIS_URL?.trim() || undefined,
    redisKeyPrefix: env.REDIS_KEY_PREFIX?.trim() || "stg",
    host,
    adminHost,
    clientPort,
    adminPort,
    clientOrigins,
    adminOrigins,
    insecureLocalDev,
    keyPepper,
    encryptionKeyring: parseEncryptionKeyring(rawEncryptionKeys),
    gatewayBaseUrl: (env.GATEWAY_BASE_URL?.trim() || "http://127.0.0.1:8080").replace(/\/+$/, ""),
    dbMaxConnections: parseIntInRange(env.DB_MAX_CONNECTIONS, 12, 1, 100, "DB_MAX_CONNECTIONS"),
    sessionTtlSec: parseIntInRange(
      env.SESSION_TTL_SEC,
      7 * 86_400,
      300,
      90 * 86_400,
      "SESSION_TTL_SEC",
    ),
    oauthStateTtlSec: parseIntInRange(
      env.OAUTH_STATE_TTL_SEC,
      300,
      30,
      1800,
      "OAUTH_STATE_TTL_SEC",
    ),
    allowPrivateUpstream,
    allowPrivateAlertWebhooks,
    privateUpstreamCidrs,
    trustedProxyCidrs,
    alertSigningSecret,
    adminBootstrapToken: env.ADMIN_BOOTSTRAP_TOKEN?.trim() || undefined,
    smtpConfiguredFallback: Boolean(env.SMTP_HOST?.trim()),
    oauth: loadOAuthConfig(env),
    payments: loadPaymentsConfig(env, allowPrivateUpstream, privateUpstreamCidrs),
  };
}
