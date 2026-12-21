import type { SQL } from "bun";
import { drizzle } from "drizzle-orm/bun-sql";
import {
  apiKeySpendBuckets,
  usageCharges,
  usageChargesArchivedMonths,
  usageDailyRollups,
  walletGrants,
  walletTransactions,
  wallets,
} from "./billing.ts";
import {
  adminAuditLogs,
  channelKeys,
  channels,
  modelRoutes,
  models,
  platformSettings,
  pricingCatalog,
} from "./catalog.ts";
import { schemaMigrations } from "./columns.ts";
import {
  invoices,
  paymentOrders,
  paymentRefunds,
  plans,
  redeemCodeClaims,
  redeemCodes,
  referralRewards,
  subscriptions,
} from "./commerce.ts";
import {
  apiKeys,
  oauthAccounts,
  orgInvitations,
  orgMembers,
  organizations,
  sessions,
  users,
} from "./identity.ts";

export const userTables = {
  users,
  oauthAccounts,
  sessions,
  organizations,
  orgMembers,
  orgInvitations,
  apiKeys,
  platformSettings,
  adminAuditLogs,
  channels,
  channelKeys,
  models,
  modelRoutes,
  pricingCatalog,
  wallets,
  walletGrants,
  walletTransactions,
  apiKeySpendBuckets,
  usageCharges,
  usageChargesArchivedMonths,
  usageDailyRollups,
  plans,
  subscriptions,
  paymentOrders,
  paymentRefunds,
  invoices,
  redeemCodes,
  redeemCodeClaims,
  referralRewards,
} as const;

export const dbSchema = {
  schemaMigrations,
  ...userTables,
} as const;

export function createDrizzle(db: SQL) {
  return drizzle({ client: db, schema: dbSchema });
}

export type DrizzleDb = ReturnType<typeof createDrizzle>;

export {
  schemaMigrations,
  users,
  oauthAccounts,
  sessions,
  organizations,
  orgMembers,
  orgInvitations,
  apiKeys,
  platformSettings,
  adminAuditLogs,
  channels,
  channelKeys,
  models,
  modelRoutes,
  pricingCatalog,
  wallets,
  walletGrants,
  walletTransactions,
  apiKeySpendBuckets,
  usageCharges,
  usageChargesArchivedMonths,
  usageDailyRollups,
  plans,
  subscriptions,
  paymentOrders,
  paymentRefunds,
  invoices,
  redeemCodes,
  redeemCodeClaims,
  referralRewards,
};

export type {
  ApiKeySpendWindow,
  ChannelRoutingPolicy,
  ChannelSoftBudgetWindow,
  FiatCurrency,
  InvoiceStatus,
  OAuthProvider,
  OrgMemberRole,
  OrganizationKind,
  PaymentOrderKind,
  PaymentOrderStatus,
  PaymentProvider,
  PaymentRefundKind,
  PaymentRefundStatus,
  PlanBillingCycle,
  PlanResetInterval,
  PricingSource,
  ReferralTriggerType,
  SessionAudience,
  SubscriptionStatus,
  UsageChargeStatus,
  UsageRollupWatermark,
  UserRole,
  WalletGrantSource,
  WalletTransactionGrantBreakdownItem,
  WalletTransactionKind,
} from "./columns.ts";
