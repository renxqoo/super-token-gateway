import type { SettlementCurrency } from "@gateway/kernel";
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import {
  type ApiKeySpendWindow,
  type OAuthProvider,
  type OrgMemberRole,
  type OrgProviderSort,
  type OrganizationKind,
  type SessionAudience,
  type UserRole,
  pgJsonb,
  pgTimestamptz,
} from "./columns.ts";
import { currencies } from "./currencies.ts";

export const users = pgTable(
  "users",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    email: text("email").notNull().unique(),
    emailVerified: boolean("email_verified").notNull().default(false),
    passwordHash: text("password_hash"),
    name: text("name").notNull().default(""),
    avatarUrl: text("avatar_url"),
    role: text("role").$type<UserRole>().notNull().default("USER"),
    disabled: boolean("disabled").notNull().default(false),
    createdAt: pgTimestamptz("created_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    check("users_email_lower_check", sql`${t.email} = lower(${t.email})`),
    check("users_role_check", sql`${t.role} IN ('USER', 'SUPER_ADMIN')`),
  ],
);

export const oauthAccounts = pgTable(
  "oauth_accounts",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    provider: text("provider").$type<OAuthProvider>().notNull(),
    providerAccountId: text("provider_account_id").notNull(),
    email: text("email").notNull(),
    createdAt: pgTimestamptz("created_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    unique("oauth_accounts_provider_account_uidx").on(t.provider, t.providerAccountId),
    index("oauth_accounts_user_idx").on(t.userId),
    check("oauth_accounts_provider_check", sql`${t.provider} IN ('github', 'google')`),
    check("oauth_accounts_email_lower_check", sql`${t.email} = lower(${t.email})`),
  ],
);

export const sessions = pgTable(
  "sessions",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    audience: text("audience").$type<SessionAudience>().notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: pgTimestamptz("expires_at").notNull(),
    ip: text("ip"),
    userAgent: text("user_agent"),
    createdAt: pgTimestamptz("created_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    index("sessions_user_idx").on(t.userId),
    index("sessions_expires_at_idx").on(t.expiresAt),
    check("sessions_audience_check", sql`${t.audience} IN ('client', 'admin')`),
  ],
);

export const organizations = pgTable(
  "organizations",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    name: text("name").notNull(),
    slug: text("slug").notNull().unique(),
    kind: text("kind").$type<OrganizationKind>().notNull().default("PERSONAL"),
    settlementCurrency: text("settlement_currency")
      .$type<SettlementCurrency>()
      .notNull()
      .references(() => currencies.code, { onDelete: "restrict" }),
    customerGroupId: text("customer_group_id"),
    referralCode: text("referral_code").notNull().unique(),
    referredByOrgId: uuid("referred_by_org_id").references((): AnyPgColumn => organizations.id, {
      onDelete: "set null",
    }),
    minBalanceAtoms: bigint("min_balance_atoms", { mode: "bigint" }).notNull().default(0n),
    maxConcurrency: integer("max_concurrency").notNull().default(20),
    allowedIpCidrs: text("allowed_ip_cidrs")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    enforceIpAllowlistOnConsole: boolean("enforce_ip_allowlist_on_console")
      .notNull()
      .default(false),
    allowMemberKeyCreation: boolean("allow_member_key_creation").notNull().default(true),
    rpmLimit: integer("rpm_limit"),
    tpmLimit: bigint("tpm_limit", { mode: "bigint" }),
    isInternal: boolean("is_internal").notNull().default(false),
    disabled: boolean("disabled").notNull().default(false),
    createdAt: pgTimestamptz("created_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    index("organizations_kind_internal_created_idx").on(t.isInternal, t.kind, t.createdAt, t.id),
    check("organizations_kind_check", sql`${t.kind} IN ('PERSONAL', 'TEAM')`),
    check("organizations_not_self_referred_check", sql`${t.referredByOrgId} <> ${t.id}`),
    check("organizations_max_concurrency_check", sql`${t.maxConcurrency} >= 1`),
    check("organizations_allowed_ip_cidrs_len_check", sql`cardinality(${t.allowedIpCidrs}) <= 128`),
    check("organizations_rpm_limit_check", sql`${t.rpmLimit} IS NULL OR ${t.rpmLimit} >= 0`),
    check("organizations_tpm_limit_check", sql`${t.tpmLimit} IS NULL OR ${t.tpmLimit} >= 0`),
  ],
);

export const orgMembers = pgTable(
  "org_members",
  {
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: text("role").$type<OrgMemberRole>().notNull(),
    suspended: boolean("suspended").notNull().default(false),
    createdAt: pgTimestamptz("created_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    primaryKey({ columns: [t.organizationId, t.userId] }),
    index("org_members_user_idx").on(t.userId),
    check("org_members_role_check", sql`${t.role} IN ('OWNER', 'ADMIN', 'MEMBER')`),
  ],
);

export const orgInvitations = pgTable(
  "org_invitations",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    invitedByUserId: uuid("invited_by_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    role: text("role").$type<OrgMemberRole>().notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: pgTimestamptz("expires_at").notNull(),
    acceptedAt: pgTimestamptz("accepted_at"),
    createdAt: pgTimestamptz("created_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    index("org_invitations_org_idx").on(t.organizationId),
    index("org_invitations_invited_by_idx").on(t.invitedByUserId),
    index("org_invitations_email_idx").on(t.email),
    check("org_invitations_email_lower_check", sql`${t.email} = lower(${t.email})`),
    check("org_invitations_role_check", sql`${t.role} IN ('OWNER', 'ADMIN', 'MEMBER')`),
  ],
);

export const orgBillingProfiles = pgTable(
  "org_billing_profiles",
  {
    organizationId: uuid("organization_id")
      .primaryKey()
      .references(() => organizations.id, { onDelete: "cascade" }),
    legalName: text("legal_name").notNull().default(""),
    taxId: text("tax_id"),
    billingEmail: text("billing_email"),
    addressLine1: text("address_line1"),
    city: text("city"),
    country: text("country"),
    updatedAt: pgTimestamptz("updated_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    check(
      "org_billing_profiles_country_check",
      sql`${t.country} IS NULL OR ${t.country} ~ '^[A-Z]{2}$'`,
    ),
  ],
);

export const orgRoutingPreferences = pgTable(
  "org_routing_preferences",
  {
    organizationId: uuid("organization_id")
      .primaryKey()
      .references(() => organizations.id, { onDelete: "cascade" }),
    defaultProviderSort: text("default_provider_sort")
      .$type<OrgProviderSort>()
      .notNull()
      .default("default"),
    allowedProviders: text("allowed_providers")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    ignoredProviders: text("ignored_providers")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    fallbackModels: text("fallback_models")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    zdrOnly: boolean("zdr_only").notNull().default(false),
    playgroundPresets: pgJsonb<Record<string, unknown>>("playground_presets")
      .notNull()
      .default(sql`'{}'::jsonb`),
    updatedAt: pgTimestamptz("updated_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    check(
      "org_routing_preferences_sort_check",
      sql`${t.defaultProviderSort} IN ('default', 'price', 'latency', 'throughput')`,
    ),
    check(
      "org_routing_preferences_presets_check",
      sql`jsonb_typeof(${t.playgroundPresets}) = 'object'`,
    ),
  ],
);

export const apiKeys = pgTable(
  "api_keys",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    memberUserId: uuid("member_user_id"),
    name: text("name").notNull(),
    keyPrefix: text("key_prefix").notNull(),
    keyHash: text("key_hash").notNull().unique(),
    allowedModels: text("allowed_models").array(),
    allowedIpCidrs: text("allowed_ip_cidrs")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    tags: text("tags")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    rpmLimit: integer("rpm_limit"),
    tpmLimit: bigint("tpm_limit", { mode: "bigint" }),
    maxConcurrency: integer("max_concurrency"),
    spendLimitAtoms: bigint("spend_limit_atoms", { mode: "bigint" }),
    spendLimitWindow: text("spend_limit_window").$type<ApiKeySpendWindow>(),
    enabled: boolean("enabled").notNull().default(true),
    disabledByAdmin: boolean("disabled_by_admin").notNull().default(false),
    disabledByPlatformAdmin: boolean("disabled_by_platform_admin").notNull().default(false),
    revokedAt: pgTimestamptz("revoked_at"),
    expiresAt: pgTimestamptz("expires_at"),
    lastUsedAt: pgTimestamptz("last_used_at"),
    createdAt: pgTimestamptz("created_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    foreignKey({
      name: "api_keys_member_fkey",
      columns: [t.organizationId, t.memberUserId],
      foreignColumns: [orgMembers.organizationId, orgMembers.userId],
    }).onDelete("cascade"),
    index("api_keys_org_idx").on(t.organizationId),
    index("api_keys_created_by_idx").on(t.createdByUserId),
    index("api_keys_org_member_idx")
      .on(t.organizationId, t.memberUserId)
      .where(sql`${t.memberUserId} IS NOT NULL`),
    index("api_keys_member_user_idx")
      .on(t.memberUserId)
      .where(sql`${t.memberUserId} IS NOT NULL`),
    check("api_keys_rpm_limit_check", sql`${t.rpmLimit} IS NULL OR ${t.rpmLimit} >= 1`),
    check("api_keys_tpm_limit_check", sql`${t.tpmLimit} IS NULL OR ${t.tpmLimit} >= 1`),
    check(
      "api_keys_max_concurrency_check",
      sql`${t.maxConcurrency} IS NULL OR ${t.maxConcurrency} >= 1`,
    ),
    check(
      "api_keys_spend_limit_atoms_check",
      sql`${t.spendLimitAtoms} IS NULL OR ${t.spendLimitAtoms} >= 0`,
    ),
    check(
      "api_keys_spend_limit_window_check",
      sql`${t.spendLimitWindow} IS NULL OR ${t.spendLimitWindow} IN ('DAILY', 'MONTHLY', 'LIFETIME')`,
    ),
    check(
      "api_keys_spend_limit_pair_check",
      sql`${t.spendLimitAtoms} IS NULL OR ${t.spendLimitWindow} IS NOT NULL`,
    ),
    check("api_keys_allowed_ip_cidrs_len_check", sql`cardinality(${t.allowedIpCidrs}) <= 128`),
  ],
);

export const enterpriseMemberAllocations = pgTable(
  "enterprise_member_allocations",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    currency: text("currency")
      .$type<SettlementCurrency>()
      .notNull()
      .references(() => currencies.code, { onDelete: "restrict" }),
    allocatedAtoms: bigint("allocated_atoms", { mode: "bigint" }).notNull(),
    spentAtoms: bigint("spent_atoms", { mode: "bigint" }).notNull().default(0n),
    expiresAt: pgTimestamptz("expires_at"),
    revokedAt: pgTimestamptz("revoked_at"),
    revokedByUserId: uuid("revoked_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    reason: text("reason"),
    allocationVersion: bigint("allocation_version", { mode: "bigint" }).notNull().default(0n),
    createdAt: pgTimestamptz("created_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    uniqueIndex("enterprise_member_allocations_active_uidx")
      .on(t.organizationId, t.userId)
      .where(sql`${t.revokedAt} IS NULL`),
    index("enterprise_member_allocations_org_idx").on(t.organizationId, t.createdAt),
    index("enterprise_member_allocations_expiry_idx")
      .on(t.expiresAt)
      .where(sql`${t.revokedAt} IS NULL AND ${t.expiresAt} IS NOT NULL`),
    check("enterprise_member_allocations_allocated_check", sql`${t.allocatedAtoms} > 0`),
    check("enterprise_member_allocations_spent_check", sql`${t.spentAtoms} >= 0`),
    check("enterprise_member_allocations_version_check", sql`${t.allocationVersion} >= 0`),
  ],
);
