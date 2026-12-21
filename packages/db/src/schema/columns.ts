import { sql } from "drizzle-orm";
import { customType, integer, pgTable, text } from "drizzle-orm/pg-core";

export type UserRole = "USER" | "SUPER_ADMIN";
export type OAuthProvider = "github" | "google";
export type SessionAudience = "client" | "admin";
export type OrganizationKind = "PERSONAL" | "TEAM";
export type OrgMemberRole = "OWNER" | "ADMIN" | "MEMBER";
export type ApiKeySpendWindow = "DAILY" | "MONTHLY" | "LIFETIME";
export type ChannelSoftBudgetWindow = "DAILY" | "MONTHLY";
export type PricingSource = "MANUAL" | "SYNC";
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
export type PlanBillingCycle = "MONTHLY" | "YEARLY";
export type FiatCurrency = "USD" | "CNY";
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
