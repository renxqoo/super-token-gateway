import { sql } from "drizzle-orm";
import {
  boolean,
  bigint,
  check,
  foreignKey,
  index,
  integer,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { billingAccounts, enterpriseAccounts, enterpriseMembers } from "./schema-catalog.ts";
import type { LotKind, WalletPolicy } from "./types.ts";

export const wallets = pgTable(
  "wallets",
  {
    id: uuid("id").primaryKey(),
    billingAccountId: uuid("billing_account_id")
      .notNull()
      .references(() => billingAccounts.id),
    currency: text("currency").notNull(),
    policy: text("policy").$type<WalletPolicy>().notNull().default("GIFT_FIRST"),
    availableAtoms: numeric("available_atoms", { precision: 38, scale: 0 }).notNull().default("0"),
    reservedAtoms: numeric("reserved_atoms", { precision: 38, scale: 0 }).notNull().default("0"),
    spentAtoms: numeric("spent_atoms").notNull().default("0"),
    expiredAtoms: numeric("expired_atoms").notNull().default("0"),
    debtAtoms: numeric("debt_atoms", { precision: 38, scale: 0 }).notNull().default("0"),
    creditLimitAtoms: numeric("credit_limit_atoms", { precision: 38, scale: 0 })
      .notNull()
      .default("0"),
    creditReservedAtoms: numeric("credit_reserved_atoms", { precision: 38, scale: 0 })
      .notNull()
      .default("0"),
    creditPolicyVersion: numeric("credit_policy_version", { precision: 38, scale: 0 })
      .notNull()
      .default("0"),
    manualFrozen: boolean("manual_frozen").notNull().default(false),
    evidenceDisputed: boolean("evidence_disputed").notNull().default(false),
    freezeReason: text("freeze_reason"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique("wallets_billing_account_id_currency_key").on(t.billingAccountId, t.currency),
    check(
      "wallets_lifetime_atoms_integer_check",
      sql`${t.spentAtoms} < 'Infinity'::numeric AND ${t.expiredAtoms} < 'Infinity'::numeric
          AND scale(${t.spentAtoms}) = 0 AND scale(${t.expiredAtoms}) = 0`,
    ),
  ],
);

export const pointPurchaseCreditBlocks = pgTable(
  "point_purchase_credit_blocks",
  {
    walletId: uuid("wallet_id")
      .notNull()
      .references(() => wallets.id),
    externalRef: text("external_ref").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
      .notNull()
      .defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.walletId, t.externalRef] })],
);

export const pointRefundCapacity = pgTable(
  "point_refund_capacity",
  {
    walletId: uuid("wallet_id")
      .notNull()
      .references(() => wallets.id),
    externalRef: text("external_ref").notNull(),
    atoms: numeric("atoms", { precision: 38, scale: 0 }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.walletId, t.externalRef] }),
    check("point_refund_capacity_atoms_check", sql`${t.atoms} > 0`),
  ],
);

export const enterpriseAllocations = pgTable(
  "enterprise_allocations",
  {
    id: uuid("id").primaryKey(),
    billingAccountId: uuid("billing_account_id").notNull(),
    memberId: uuid("member_id").notNull(),
    actorId: uuid("actor_id").notNull(),
    walletId: uuid("wallet_id")
      .notNull()
      .references(() => wallets.id),
    amountAtoms: numeric("amount_atoms", { precision: 38, scale: 0 }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "string" }),
    reason: text("reason").notNull(),
    issuedOrder: bigint("issued_order", { mode: "bigint" }).generatedAlwaysAsIdentity(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
      .notNull()
      .default(sql`clock_timestamp()`),
    revokedAt: timestamp("revoked_at", { withTimezone: true, mode: "string" }),
    revocationId: uuid("revocation_id").unique(),
    revokedBy: uuid("revoked_by"),
    revocationReason: text("revocation_reason"),
  },
  (t) => [
    foreignKey({
      columns: [t.billingAccountId, t.memberId],
      foreignColumns: [enterpriseMembers.billingAccountId, enterpriseMembers.id],
    }),
    check("enterprise_allocations_amount_atoms_check", sql`${t.amountAtoms} > 0`),
    index("enterprise_allocations_member_idx").on(
      t.billingAccountId,
      t.memberId,
      t.createdAt.desc(),
    ),
    index("enterprise_allocations_expiry_idx")
      .on(t.expiresAt, t.walletId)
      .where(sql`${t.revokedAt} IS NULL`),
  ],
);

export const walletLots = pgTable(
  "wallet_lots",
  {
    id: uuid("id").primaryKey(),
    walletId: uuid("wallet_id")
      .notNull()
      .references(() => wallets.id),
    externalRef: text("external_ref").notNull(),
    kind: text("kind").$type<LotKind>().notNull(),
    priority: integer("priority").notNull().default(100),
    models: text("models")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    operations: text("operations")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "string" }),
    enterpriseAllocationId: uuid("enterprise_allocation_id").references(
      () => enterpriseAllocations.id,
    ),
    enterpriseSourceLotId: uuid("enterprise_source_lot_id"),
    issuedAtoms: numeric("issued_atoms", { precision: 38, scale: 0 }).notNull(),
    availableAtoms: numeric("available_atoms", { precision: 38, scale: 0 }).notNull(),
    reservedAtoms: numeric("reserved_atoms", { precision: 38, scale: 0 }).notNull().default("0"),
    spentAtoms: numeric("spent_atoms", { precision: 38, scale: 0 }).notNull().default("0"),
    adjustedAtoms: numeric("adjusted_atoms", { precision: 38, scale: 0 }).notNull().default("0"),
    expiredAtoms: numeric("expired_atoms", { precision: 38, scale: 0 }).notNull().default("0"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique("wallet_lots_wallet_id_external_ref_key").on(t.walletId, t.externalRef),
    index("wallet_lots_avail_idx").on(t.walletId, t.priority, t.expiresAt, t.createdAt),
    index("wallet_lots_expiry_idx").on(t.expiresAt),
    index("wallet_lots_enterprise_allocation_idx")
      .on(t.enterpriseAllocationId)
      .where(sql`${t.enterpriseAllocationId} IS NOT NULL`),
    foreignKey({ columns: [t.enterpriseSourceLotId], foreignColumns: [t.id] }),
    check("wallet_lots_issued_atoms_check", sql`${t.issuedAtoms} >= 0`),
    check("wallet_lots_adjusted_atoms_check", sql`${t.adjustedAtoms} >= 0`),
    check(
      "wallet_lots_check",
      sql`${t.issuedAtoms} = ${t.availableAtoms} + ${t.reservedAtoms} + ${t.spentAtoms} + ${t.expiredAtoms} + ${t.adjustedAtoms}`,
    ),
    check(
      "wallet_lots_enterprise_scope_check",
      sql`
      (${t.enterpriseAllocationId} IS NULL) = (${t.enterpriseSourceLotId} IS NULL)
    `,
    ),
  ],
);

export const enterpriseSettlementOverruns = pgTable(
  "enterprise_settlement_overruns",
  {
    requestId: uuid("request_id").primaryKey(),
    billingAccountId: uuid("billing_account_id")
      .notNull()
      .references(() => enterpriseAccounts.billingAccountId),
    memberId: uuid("member_id")
      .notNull()
      .references(() => enterpriseMembers.id),
    currency: text("currency").notNull(),
    authorizedAtoms: numeric("authorized_atoms", { precision: 38, scale: 0 }).notNull(),
    actualAtoms: numeric("actual_atoms", { precision: 38, scale: 0 }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    check("enterprise_settlement_overruns_authorized_atoms_check", sql`${t.authorizedAtoms} >= 0`),
    check("enterprise_settlement_overruns_check", sql`${t.actualAtoms} > ${t.authorizedAtoms}`),
  ],
);
