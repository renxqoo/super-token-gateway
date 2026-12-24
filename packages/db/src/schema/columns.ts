import type { CurrencyCode } from "@gateway/kernel";
import { sql } from "drizzle-orm";
import { customType, integer, pgTable, text } from "drizzle-orm/pg-core";

export type UserRole = "USER" | "SUPER_ADMIN";
export type OAuthProvider = "github" | "google";
export type SessionAudience = "client" | "admin";
export type OrganizationKind = "PERSONAL" | "TEAM";
export type OrgMemberRole = "OWNER" | "ADMIN" | "MEMBER";
export type EnterpriseApplicationStatus = "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED";
export type EnterpriseOnboardingMode = "APPROVAL" | "AUTO" | "ADMIN_ONLY";
export type OrgProviderSort = "default" | "price" | "latency" | "throughput";
export type ApiKeySpendWindow = "DAILY" | "MONTHLY" | "LIFETIME";
export type ChannelSoftBudgetWindow = "DAILY" | "MONTHLY";
export type ChannelForcedStatus = "NORMAL" | "DRAINING" | "DISABLED";
export type ChannelHealthEventKind =
  | "PROBE_OK"
  | "PROBE_FAIL"
  | "CIRCUIT_OPEN"
  | "CIRCUIT_RESET"
  | "SOFT_BUDGET_DISABLED"
  | "RUNTIME_OVERRIDE";
export type CurrencyKind = "FIAT" | "VIRTUAL";
export type PriceSide = "CUSTOMER" | "SUPPLIER";
export type PriceBasis = "PROVIDER_USAGE" | "INPUT_CHARACTERS" | "REQUEST_COMPLETION";
export type PricingSource = "MANUAL" | "SYNC";
export type ModifierLayer = "PRODUCT" | "COMMERCIAL";
export type ModifierKind = "MULTIPLIER" | "EXACT_RATE_CARD";
export type ModifierStacking = "MULTIPLY" | "BEST_FOR_CUSTOMER" | "EXCLUSIVE";
export type OrgOverrideKind = "EXACT_PRICE" | "MULTIPLIER";
export type WalletGrantSource =
  "SIGNUP_BONUS" | "TOPUP_BONUS" | "REDEEM_CODE" | "REFERRAL_REWARD" | "ADMIN_GRANT";
export type WalletTransactionKind =
  | "TOPUP"
  | "USAGE_BATCH"
  | "CHARGE_REFUND"
  | "REFUND"
  | "CHARGEBACK"
  | "GRANT_CREDIT"
  | "GRANT_EXPIRE"
  | "SUBSCRIPTION_GRANT"
  | "SUBSCRIPTION_RESET"
  | "SUBSCRIPTION_EXPIRE"
  | "REDEEM"
  | "REFERRAL_REWARD"
  | "REFERRAL_CLAWBACK"
  | "ADMIN_ADJUST";
export type UsageChargeStatus = "SETTLED" | "ERROR";
export type AsyncTaskOperation = "videos" | "batches";
export type AsyncTaskStatus = "QUEUED" | "PROCESSING" | "SUCCEEDED" | "FAILED" | "CANCELLED";
export type AsyncTaskFailureCategory =
  | "UPSTREAM_SYSTEM"
  | "TIMEOUT"
  | "USER_CANCELLED"
  | "CONTENT_POLICY"
  | "INVALID_INPUT"
  | "UPSTREAM_BILLED"
  | "UNKNOWN";
export type AsyncTaskRefundEligibility =
  | "PENDING"
  | "AUTO_REFUNDED"
  | "DENIED_USER_CANCELLED"
  | "DENIED_POLICY_OR_CLIENT"
  | "DENIED_UPSTREAM_BILLED"
  | "DENIED_ABUSE_LIMIT"
  | "MANUAL_REVIEW"
  | "NOT_APPLICABLE";
export type AlertRuleKind = "LOW_BALANCE" | "DAILY_SPEND" | "ERROR_RATE";
export type AlertDeliveryChannel = "WEBHOOK" | "EMAIL";
export type AlertDeliveryStatus = "PENDING" | "DELIVERED" | "FAILED";
export type UsageMonitorRuleCode =
  "SPEND_SPIKE" | "ERROR_BURST" | "HIGH_REJECT_RATE" | "KEY_ABUSE" | "IP_BLOCK_BURST";
export type RateLimitOverrideScope = "ORG" | "API_KEY";
export type UsageMonitorSeverity = "INFO" | "WARN" | "CRITICAL";
export type UsageMonitorStatus = "OPEN" | "ACKNOWLEDGED" | "RESOLVED";
export type MailJobTemplate =
  "ORG_INVITE" | "ALERT" | "PASSWORD_RESET" | "EMAIL_VERIFY" | "ACCOUNT_ACTIVATION";
export type MailJobStatus = "PENDING" | "SENT" | "FAILED";
export type PlanBillingCycle = "MONTHLY" | "YEARLY";
export type FiatCurrency = CurrencyCode;
export type PlanResetInterval = "DAILY" | "MONTHLY";
export type SubscriptionStatus = "ACTIVE" | "PAST_DUE" | "CANCELLED" | "EXPIRED";
export type PaymentOrderKind = "TOPUP" | "SUBSCRIPTION";
export type PaymentProvider = "stripe" | "alipay" | "wechat" | "epay";
export type PaymentOrderStatus =
  "PENDING" | "PAID" | "PARTIALLY_REFUNDED" | "REFUNDED" | "CHARGEBACK" | "FAILED" | "EXPIRED";
export type PaymentRefundKind = "REFUND" | "CHARGEBACK";
export type PaymentRefundStatus = "PENDING" | "SUCCEEDED" | "FAILED";
export type InvoiceStatus = "ISSUED" | "VOID";
export type ReferralTriggerType = "FIRST_TOPUP" | "TOPUP" | "USAGE";

export type UsageRollupWatermark = {
  last_commit_xid: string;
  last_id: string;
};

export type ChannelRoutingPolicy = {
  zdr?: boolean;
  region?: string;
  extra_headers?: Record<string, string>;
};

export type UpstreamBalanceItem = {
  currency: string;
  total: string;
  granted?: string;
  topped_up?: string;
};

export type UpstreamBalanceSnapshot = {
  status: "ok" | "unsupported" | "error";
  balances?: readonly UpstreamBalanceItem[];
  currency: CurrencyCode | null;
  balance: string | null;
  checked_at: string;
  error_message?: string | null;
  raw_detail?: Record<string, unknown>;
};

export type FallbackSubsidyPolicy = {
  enabled?: boolean;
  max_subsidy_per_request_atoms?: string;
  max_subsidy_per_hour_atoms?: string;
};

export type InferenceLogAttempt = {
  channel_id: string;
  channel_key_hint?: string | null;
  upstream_model: string;
  status: number;
  latency_ms: number;
  ttft_ms?: number | null;
  retry_kind?: string | null;
  error_code?: string | null;
};

export type PricingSnapshotSummary = {
  rc?: string;
  sc?: string;
  mods?: string[];
  fx?: string;
  tier?: number;
  [key: string]: unknown;
};

export type WalletTransactionGrantBreakdownItem = {
  grant_id: string;
  delta_atoms: string;
};

export function pgJsonb<T>(name: string) {
  return customType<{ data: T; driverData: T }>({
    dataType() {
      return "jsonb";
    },
    toDriver(value: T): T {
      return value;
    },
    fromDriver(value: unknown): T {
      if (typeof value === "string") {
        try {
          return JSON.parse(value) as T;
        } catch {
          return value as T;
        }
      }
      return value as T;
    },
  })(name);
}

export function pgTimestamptz(name: string) {
  return customType<{ data: string; driverData: Date | string }>({
    dataType() {
      return "timestamp with time zone";
    },
    toDriver(value: string): string {
      return value;
    },
    fromDriver(value: Date | string): string {
      if (value instanceof Date) return value.toISOString();
      const parsed = new Date(value);
      return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString();
    },
  })(name);
}

export function pgBytea(name: string) {
  return customType<{ data: Uint8Array; driverData: Uint8Array | Buffer | string }>({
    dataType() {
      return "bytea";
    },
    toDriver(value: Uint8Array): Uint8Array {
      return value;
    },
    fromDriver(value: Uint8Array | Buffer | string): Uint8Array {
      if (value instanceof Uint8Array) return value;
      if (typeof value === "string") {
        const hex = value.startsWith("\\x") ? value.slice(2) : value;
        return Uint8Array.from(Buffer.from(hex, "hex"));
      }
      return new Uint8Array(value);
    },
  })(name);
}

export function pgXid8(name: string) {
  return customType<{ data: string; driverData: string | number | bigint }>({
    dataType() {
      return "xid8";
    },
    toDriver(value: string): string {
      return value;
    },
    fromDriver(value: string | number | bigint): string {
      return String(value);
    },
  })(name);
}

export const schemaMigrations = pgTable("schema_migrations", {
  version: integer("version").primaryKey(),
  checksum: text("checksum").notNull(),
  manifest: pgJsonb<Record<string, unknown>>("manifest").notNull(),
  appliedAt: pgTimestamptz("applied_at")
    .notNull()
    .default(sql`now()`),
});
