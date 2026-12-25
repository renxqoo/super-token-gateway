import { createMemoryQuotaGuard, createRedisQuotaGuard, type QuotaGuard } from "@gateway/billing";
import type { AuthSessionResponse, AuthUserView } from "@gateway/contracts";
import { createDbPool } from "@gateway/db";
import {
  createAlipayAdapter,
  createEpayAdapter,
  createPaymentsService,
  createStripeAdapter,
  createWechatAdapter,
  type PaymentAdapter,
  type PaymentsService,
} from "@gateway/payments";
import { VertexTokens } from "@gateway/runtime";
import type { SQL } from "bun";
import type { ConsoleConfig } from "./config.ts";
import { createOAuthStateStore, type OAuthFetchFn, type OAuthStateStore } from "./oauth.ts";
import { createConsoleRedis, type ConsoleRedis } from "./redis.ts";
import {
  createAuthRateLimiter,
  createGatewayInvalidator,
  type AuthRateLimiter,
  type GatewayInvalidator,
} from "./security.ts";

type AuthSessionInfo = AuthSessionResponse["session"];

export type AuthContext = {
  readonly user: AuthUserView;
  readonly session: AuthSessionInfo;
};

export type ConsoleEnv = {
  Bindings: {
    peerIp?: string | undefined;
  };
  Variables: {
    auth?: AuthContext | undefined;
    clientIp?: string | undefined;
  };
};

export type ConsoleMetrics = {
  clientRequests: number;
  adminRequests: number;
  webhookRequests: number;
  oauthLogins: number;
  renderPrometheus(): string;
};

export function createConsoleMetrics(): ConsoleMetrics {
  const metrics: ConsoleMetrics = {
    clientRequests: 0,
    adminRequests: 0,
    webhookRequests: 0,
    oauthLogins: 0,
    renderPrometheus() {
      return [
        "# HELP stg_console_client_requests_total Total client API requests.",
        "# TYPE stg_console_client_requests_total counter",
        `stg_console_client_requests_total ${metrics.clientRequests}`,
        "# HELP stg_console_admin_requests_total Total admin API requests.",
        "# TYPE stg_console_admin_requests_total counter",
        `stg_console_admin_requests_total ${metrics.adminRequests}`,
        "# HELP stg_console_webhook_requests_total Total payment webhook requests.",
        "# TYPE stg_console_webhook_requests_total counter",
        `stg_console_webhook_requests_total ${metrics.webhookRequests}`,
        "# HELP stg_console_oauth_logins_total Total completed OAuth logins.",
        "# TYPE stg_console_oauth_logins_total counter",
        `stg_console_oauth_logins_total ${metrics.oauthLogins}`,
        "",
      ].join("\n");
    },
  };
  return metrics;
}

export type ConsoleDeps = {
  readonly config: ConsoleConfig;
  readonly db: SQL;
  readonly ownsDb: boolean;
  readonly redis: ConsoleRedis | null;
  readonly quotaGuard: QuotaGuard;
  readonly ownsQuotaGuard: boolean;
  readonly invalidator: GatewayInvalidator;
  readonly authRateLimiter: AuthRateLimiter;
  readonly payments: PaymentsService;
  readonly oauthStateStore: OAuthStateStore;
  readonly vertexTokens: VertexTokens;
  readonly oauthFetch?: OAuthFetchFn | undefined;
  readonly playgroundFetch?: typeof fetch | undefined;
  readonly upstreamFetch?: typeof fetch | undefined;
  readonly metrics: ConsoleMetrics;
};

export type CreateConsoleDepsOptions = {
  readonly config: ConsoleConfig;
  readonly db?: SQL | undefined;
  readonly quotaGuard?: QuotaGuard | undefined;
  readonly authRateLimiter?: AuthRateLimiter | undefined;
  readonly vertexTokens?: VertexTokens | undefined;
  readonly paymentAdapters?:
    Readonly<Partial<Record<"stripe" | "alipay" | "wechat" | "epay", PaymentAdapter>>> | undefined;
  readonly oauthFetch?: OAuthFetchFn | undefined;
  readonly playgroundFetch?: typeof fetch | undefined;
  readonly upstreamFetch?: typeof fetch | undefined;
};

export function createConsoleDeps(options: CreateConsoleDepsOptions): ConsoleDeps {
  const { config } = options;
  const ownsDb = !options.db;
  const db =
    options.db ?? createDbPool(config.databaseUrl, "console", { max: config.dbMaxConnections });
  const ownsQuotaGuard = !options.quotaGuard;
  const quotaGuard =
    options.quotaGuard ??
    (config.redisUrl
      ? createRedisQuotaGuard(config.redisUrl, {
          keyPrefix: config.redisKeyPrefix,
          enableEscrowLeases: false,
        })
      : createMemoryQuotaGuard());
  const consoleRedis = config.redisUrl ? createConsoleRedis(config.redisUrl) : null;
  const invalidator = createGatewayInvalidator({
    quotaGuard,
    redis: consoleRedis,
    redisKeyPrefix: config.redisKeyPrefix,
  });
  const authRateLimiter =
    options.authRateLimiter ??
    createAuthRateLimiter({
      redis: consoleRedis,
      redisKeyPrefix: config.redisKeyPrefix,
    });

  const primaryClientOrigin = config.clientOrigins[0] ?? "http://127.0.0.1:8092";
  const stripeConfig = config.payments.stripe
    ? {
        ...config.payments.stripe,
        returnUrl:
          config.payments.stripe.returnUrl ?? `${primaryClientOrigin}/billing?stripe=success`,
        cancelUrl:
          config.payments.stripe.cancelUrl ?? `${primaryClientOrigin}/billing?stripe=cancel`,
      }
    : undefined;
  const adapters: Partial<Record<"stripe" | "alipay" | "wechat" | "epay", PaymentAdapter>> = {
    ...(stripeConfig ? { stripe: createStripeAdapter(stripeConfig) } : {}),
    ...(config.payments.alipay ? { alipay: createAlipayAdapter(config.payments.alipay) } : {}),
    ...(config.payments.wechat ? { wechat: createWechatAdapter(config.payments.wechat) } : {}),
    ...(config.payments.epay ? { epay: createEpayAdapter(config.payments.epay) } : {}),
    ...options.paymentAdapters,
  };
  const payments = createPaymentsService({ db, quotaGuard, adapters });
  const oauthStateStore = createOAuthStateStore({
    redis: consoleRedis,
    redisKeyPrefix: config.redisKeyPrefix,
  });
  const vertexTokens = options.vertexTokens ?? new VertexTokens();
  const metrics = createConsoleMetrics();

  return {
    config,
    db,
    ownsDb,
    redis: consoleRedis,
    quotaGuard,
    ownsQuotaGuard,
    invalidator,
    authRateLimiter,
    payments,
    oauthStateStore,
    vertexTokens,
    oauthFetch: options.oauthFetch,
    playgroundFetch: options.playgroundFetch,
    upstreamFetch: options.upstreamFetch,
    metrics,
  };
}
