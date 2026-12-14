import { z } from "zod";
import { GatewayError } from "@gateway/contracts";

export const settingRegistryKeys = [
  "auth/policy",
  "auth/turnstile",
  "oauth/github",
  "oauth/google",
  "payment/stripe",
  "payment/nowpayments",
  "mail/provider",
  "support/policy",
  "storage/object",
] as const;

export type SettingRegistryKey = (typeof settingRegistryKeys)[number];

export const stripeMethodsSchema = z.strictObject({
  card: z.boolean().default(true),
  wechat_pay: z.boolean().default(false),
  alipay: z.boolean().default(false),
  google_pay: z.boolean().default(false),
  apple_pay: z.boolean().default(false),
  paypal: z.boolean().default(false),
});

export const authPolicyConfigSchema = z.strictObject({
  password_login_enabled: z.boolean().default(true),
  public_registration_mode: z
    .enum(["closed", "invite_only", "open", "email_verified"])
    .default("invite_only"),
  password_reset_enabled: z.boolean().default(true),
  auto_link_verified_email: z.boolean().default(false),
});

export const turnstileConfigSchema = z.strictObject({
  site_key: z.string().trim().max(256).default(""),
  protect_login: z.boolean().default(true),
  protect_register: z.boolean().default(true),
  protect_password_reset: z.boolean().default(true),
});

export const githubOAuthConfigSchema = z.strictObject({
  client_id: z.string().trim().max(256).default(""),
  allow_sign_up: z.boolean().default(true),
  scopes: z.string().trim().max(256).default("read:user user:email"),
});

export const googleOAuthConfigSchema = z.strictObject({
  client_id: z.string().trim().max(256).default(""),
  allow_sign_up: z.boolean().default(true),
  hosted_domain: z.string().trim().max(256).default(""),
});

export const stripeConfigSchema = z.strictObject({
  mode: z.enum(["test", "live"]).default("test"),
  account_id: z.string().trim().max(128).default(""),
  publishable_key: z.string().trim().max(256).default(""),
  methods: stripeMethodsSchema.default({
    card: true,
    wechat_pay: false,
    alipay: false,
    google_pay: false,
    apple_pay: false,
    paypal: false,
  }),
  currencies: z
    .array(z.string().regex(/^[A-Z]{3}$/))
    .min(1)
    .max(16)
    .default(["USD"]),
  min_amount_minor: z.number().int().min(100).max(10_000_000).default(500),
  max_amount_minor: z.number().int().min(100).max(100_000_000).default(1_000_000),
  step_minor: z.number().int().min(1).max(100_000).default(100),
  fee_mode: z.enum(["merchant_absorbs", "customer_pays"]).default("merchant_absorbs"),
  fee_bps: z.number().int().min(0).max(2000).default(0),
  fixed_fee_minor: z.number().int().min(0).max(10_000).default(0),
});

export const nowpaymentsConfigSchema = z.strictObject({
  sandbox: z.boolean().default(false),
  currencies: z
    .array(z.string().trim().min(2).max(32))
    .min(1)
    .max(30)
    .default(["usdttrc20", "usdterc20", "usdcsol", "usdcerc20"]),
  min_amount_minor: z.number().int().min(100).max(10_000_000).default(1000),
  max_amount_minor: z.number().int().min(100).max(100_000_000).default(5_000_000),
  fee_mode: z.enum(["merchant_absorbs", "customer_pays"]).default("merchant_absorbs"),
  credit_basis: z.enum(["gross_order", "net_settlement"]).default("gross_order"),
});

export const mailProviderConfigSchema = z.strictObject({
  driver: z.enum(["http"]).default("http"),
  endpoint_url: z.string().trim().max(512).default(""),
  from_address: z.string().trim().max(256).default(""),
  portal_url: z.string().trim().max(256).default(""),
  invite_hourly_limit: z.number().int().min(1).max(100_000).default(1000),
});

export const supportPolicyConfigSchema = z.strictObject({
  max_attachment_bytes: z.number().int().min(65_536).max(5_242_880).default(5_242_880),
  allowed_mime_types: z
    .array(z.string().trim().min(3).max(100))
    .min(1)
    .max(20)
    .default(["image/png", "image/jpeg", "image/webp", "application/pdf", "text/plain"]),
  categories: z
    .array(z.enum(["billing", "technical", "account", "enterprise", "other"]))
    .min(1)
    .max(10)
    .default(["billing", "technical", "account", "enterprise", "other"]),
});

export const storageObjectConfigSchema = z.strictObject({
  driver: z.enum(["local", "s3"]).default("local"),
  local_dir: z.string().trim().min(1).max(512).default(".local/console-storage"),
  endpoint: z.string().trim().max(512).default(""),
  region: z.string().trim().max(64).default("auto"),
  bucket: z.string().trim().max(128).default(""),
  public_base_url: z.string().trim().max(512).default(""),
});

export type SettingConfigMap = {
  "auth/policy": z.output<typeof authPolicyConfigSchema>;
  "auth/turnstile": z.output<typeof turnstileConfigSchema>;
  "oauth/github": z.output<typeof githubOAuthConfigSchema>;
  "oauth/google": z.output<typeof googleOAuthConfigSchema>;
  "payment/stripe": z.output<typeof stripeConfigSchema>;
  "payment/nowpayments": z.output<typeof nowpaymentsConfigSchema>;
  "mail/provider": z.output<typeof mailProviderConfigSchema>;
  "support/policy": z.output<typeof supportPolicyConfigSchema>;
  "storage/object": z.output<typeof storageObjectConfigSchema>;
};

export type SettingDefinition<K extends SettingRegistryKey = SettingRegistryKey> = {
  namespace: string;
  key: string;
  registryKey: K;
  title: string;
  description: string;
  defaultEnabled: boolean;
  schema: z.ZodType<SettingConfigMap[K]>;
  secretFields: readonly string[];
  callbackPath?: string;
  webhookPath?: string;
};

export const settingDefinitions: { [K in SettingRegistryKey]: SettingDefinition<K> } = {
  "auth/policy": {
    namespace: "auth",
    key: "policy",
    registryKey: "auth/policy",
    title: "Authentication & Registration Policy",
    description:
      "Control password sign-in, self-service registration mode, password reset, and OAuth email linking",
    defaultEnabled: true,
    schema: authPolicyConfigSchema,
    secretFields: [],
  },
  "auth/turnstile": {
    namespace: "auth",
    key: "turnstile",
    registryKey: "auth/turnstile",
    title: "Cloudflare Turnstile",
    description: "Human verification for sign-in, registration, and password reset forms",
    defaultEnabled: false,
    schema: turnstileConfigSchema,
    secretFields: ["secret_key"],
  },
  "oauth/github": {
    namespace: "oauth",
    key: "github",
    registryKey: "oauth/github",
    title: "GitHub OAuth",
    description: "Sign in and bind accounts using a GitHub OAuth App",
    defaultEnabled: false,
    schema: githubOAuthConfigSchema,
    secretFields: ["client_secret"],
    callbackPath: "/oauth/github",
  },
  "oauth/google": {
    namespace: "oauth",
    key: "google",
    registryKey: "oauth/google",
    title: "Google OAuth",
    description: "Sign in and bind accounts using Google OIDC with PKCE verification",
    defaultEnabled: false,
    schema: googleOAuthConfigSchema,
    secretFields: ["client_secret"],
    callbackPath: "/oauth/google",
  },
  "payment/stripe": {
    namespace: "payment",
    key: "stripe",
    registryKey: "payment/stripe",
    title: "Stripe Checkout",
    description: "Accept cards, WeChat Pay, Alipay, Apple Pay, Google Pay, and PayPal via Stripe",
    defaultEnabled: false,
    schema: stripeConfigSchema,
    secretFields: ["secret_key", "webhook_secret"],
    webhookPath: "/api/v1/integrations/payments/stripe/webhook",
  },
  "payment/nowpayments": {
    namespace: "payment",
    key: "nowpayments",
    registryKey: "payment/nowpayments",
    title: "NOWPayments Crypto",
    description: "Accept USDT/USDC cryptocurrency top-ups with signed IPN callbacks",
    defaultEnabled: false,
    schema: nowpaymentsConfigSchema,
    secretFields: ["api_key", "ipn_secret"],
    webhookPath: "/api/v1/integrations/payments/nowpayments/webhook",
  },
  "mail/provider": {
    namespace: "mail",
    key: "provider",
    registryKey: "mail/provider",
    title: "Transactional Mail Delivery",
    description:
      "HTTP mail relay for activation links, enterprise invitations, verification codes, and password resets",
    defaultEnabled: false,
    schema: mailProviderConfigSchema,
    secretFields: ["api_token"],
  },
  "support/policy": {
    namespace: "support",
    key: "policy",
    registryKey: "support/policy",
    title: "Support Tickets",
    description: "Customer support ticket intake, categories, and attachment limits",
    defaultEnabled: true,
    schema: supportPolicyConfigSchema,
    secretFields: [],
  },
  "storage/object": {
    namespace: "storage",
    key: "object",
    registryKey: "storage/object",
    title: "Object Storage",
    description:
      "Storage backend for support attachments, Playground media references, and generated assets",
    defaultEnabled: true,
    schema: storageObjectConfigSchema,
    secretFields: ["access_key_id", "secret_access_key"],
  },
};

export function resolveRegistryKey(namespace: string, key: string): SettingRegistryKey {
  const combined = `${namespace}/${key}` as SettingRegistryKey;
  if (!(combined in settingDefinitions)) {
    throw new GatewayError(404, "not_found", "Unknown system setting");
  }
  return combined;
}

export function validateSettingEnablement<K extends SettingRegistryKey>(
  registryKey: K,
  enabled: boolean,
  config: SettingConfigMap[K],
  secrets: Record<string, string>,
): void {
  if (!enabled) return;
  if (registryKey === "auth/turnstile") {
    const cfg = config as SettingConfigMap["auth/turnstile"];
    if (!cfg.site_key || !secrets.secret_key) {
      throw new GatewayError(
        400,
        "validation_error",
        "Turnstile requires site_key and secret_key when enabled",
      );
    }
  } else if (registryKey === "oauth/github") {
    const cfg = config as SettingConfigMap["oauth/github"];
    if (!cfg.client_id || !secrets.client_secret) {
      throw new GatewayError(
        400,
        "validation_error",
        "GitHub OAuth requires client_id and client_secret when enabled",
      );
    }
  } else if (registryKey === "oauth/google") {
    const cfg = config as SettingConfigMap["oauth/google"];
    if (!cfg.client_id || !secrets.client_secret) {
      throw new GatewayError(
        400,
        "validation_error",
        "Google OAuth requires client_id and client_secret when enabled",
      );
    }
  } else if (registryKey === "payment/stripe") {
    const cfg = config as SettingConfigMap["payment/stripe"];
    if (cfg.min_amount_minor > cfg.max_amount_minor) {
      throw new GatewayError(
        400,
        "validation_error",
        "min_amount_minor must not exceed max_amount_minor",
      );
    }
    if (!secrets.secret_key || !secrets.webhook_secret) {
      throw new GatewayError(
        400,
        "validation_error",
        "Stripe requires secret_key and webhook_secret when enabled",
      );
    }
    if (cfg.mode === "live" && secrets.secret_key.startsWith("sk_test_")) {
      throw new GatewayError(
        400,
        "validation_error",
        "Live Stripe mode cannot use a test secret key",
      );
    }
    if (cfg.mode === "test" && secrets.secret_key.startsWith("sk_live_")) {
      throw new GatewayError(
        400,
        "validation_error",
        "Test Stripe mode cannot use a live secret key",
      );
    }
    if (!Object.values(cfg.methods).some(Boolean)) {
      throw new GatewayError(400, "validation_error", "Enable at least one Stripe payment method");
    }
  } else if (registryKey === "payment/nowpayments") {
    const cfg = config as SettingConfigMap["payment/nowpayments"];
    if (cfg.min_amount_minor > cfg.max_amount_minor) {
      throw new GatewayError(
        400,
        "validation_error",
        "min_amount_minor must not exceed max_amount_minor",
      );
    }
    if (!secrets.api_key || !secrets.ipn_secret) {
      throw new GatewayError(
        400,
        "validation_error",
        "NOWPayments requires api_key and ipn_secret when enabled",
      );
    }
  } else if (registryKey === "mail/provider") {
    const cfg = config as SettingConfigMap["mail/provider"];
    if (!cfg.endpoint_url || !cfg.from_address || !cfg.portal_url || !secrets.api_token) {
      throw new GatewayError(
        400,
        "validation_error",
        "Mail provider requires endpoint_url, from_address, portal_url, and api_token",
      );
    }
    try {
      const endpoint = new URL(cfg.endpoint_url);
      const portal = new URL(cfg.portal_url);
      if (
        !["http:", "https:"].includes(endpoint.protocol) ||
        !["http:", "https:"].includes(portal.protocol)
      ) {
        throw new Error("protocol");
      }
    } catch {
      throw new GatewayError(
        400,
        "validation_error",
        "Mail endpoint_url and portal_url must be valid URLs",
      );
    }
  } else if (registryKey === "storage/object") {
    const cfg = config as SettingConfigMap["storage/object"];
    if (
      cfg.driver === "s3" &&
      (!cfg.endpoint || !cfg.bucket || !secrets.access_key_id || !secrets.secret_access_key)
    ) {
      throw new GatewayError(
        400,
        "validation_error",
        "S3 storage requires endpoint, bucket, access_key_id, and secret_access_key",
      );
    }
  }
}
