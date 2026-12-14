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
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import {
  billingAccounts,
  enterpriseAccounts,
  enterpriseMembers,
  pgTimestamptz,
} from "./schema-catalog.ts";
import type { LotKind, WalletPolicy } from "./types.ts";

export const walletTransfers = pgTable(
  "wallet_transfers",
  {
    id: uuid("id").primaryKey(),
    externalRef: uuid("external_ref").notNull().unique(),
    actorId: uuid("actor_id").notNull(),
    sourceUserId: uuid("source_user_id").notNull(),
    targetUserId: uuid("target_user_id").notNull(),
    sourceAccountId: uuid("source_account_id")
      .notNull()
      .references(() => billingAccounts.id),
    targetAccountId: uuid("target_account_id")
      .notNull()
      .references(() => billingAccounts.id),
    currency: text("currency").notNull(),
    amountAtoms: numeric("amount_atoms", { precision: 38, scale: 0 }).notNull(),
    sourceBeforeAtoms: numeric("source_before_atoms", { precision: 38, scale: 0 }).notNull(),
    targetBeforeAtoms: numeric("target_before_atoms", { precision: 38, scale: 0 }).notNull(),
    reason: text("reason").notNull(),
    createdAt: pgTimestamptz("created_at")
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (t) => [index("wallet_transfers_time_idx").on(t.createdAt.desc(), t.id.desc())],
);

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
    createdAt: pgTimestamptz("created_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    index("wallets_collect_debt_idx")
      .on(t.id)
      .where(sql`${t.debtAtoms} > 0`),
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
    createdAt: pgTimestamptz("created_at")
      .notNull()
      .default(sql`now()`),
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
    expiresAt: pgTimestamptz("expires_at"),
    reason: text("reason").notNull(),
    issuedOrder: bigint("issued_order", { mode: "bigint" }).generatedAlwaysAsIdentity(),
    createdAt: pgTimestamptz("created_at")
      .notNull()
      .default(sql`clock_timestamp()`),
    revokedAt: pgTimestamptz("revoked_at"),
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
    expiresAt: pgTimestamptz("expires_at"),
    enterpriseAllocationId: uuid("enterprise_allocation_id").references(
      () => enterpriseAllocations.id,
    ),
    transferOriginLotId: uuid("transfer_origin_lot_id"),
    enterpriseSourceLotId: uuid("enterprise_source_lot_id"),
    issuedAtoms: numeric("issued_atoms", { precision: 38, scale: 0 }).notNull(),
    availableAtoms: numeric("available_atoms", { precision: 38, scale: 0 }).notNull(),
    reservedAtoms: numeric("reserved_atoms", { precision: 38, scale: 0 }).notNull().default("0"),
    spentAtoms: numeric("spent_atoms", { precision: 38, scale: 0 }).notNull().default("0"),
    adjustedAtoms: numeric("adjusted_atoms", { precision: 38, scale: 0 }).notNull().default("0"),
    expiredAtoms: numeric("expired_atoms", { precision: 38, scale: 0 }).notNull().default("0"),
    createdAt: pgTimestamptz("created_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    unique("wallet_lots_wallet_id_external_ref_key").on(t.walletId, t.externalRef),
    index("wallet_lots_avail_idx").on(t.walletId, t.priority, t.expiresAt, t.createdAt),
    index("wallet_lots_expiry_idx").on(t.expiresAt),
    index("wallet_lots_enterprise_allocation_idx")
      .on(t.enterpriseAllocationId)
      .where(sql`${t.enterpriseAllocationId} IS NOT NULL`),
    index("wallet_lots_enterprise_source_idx")
      .on(t.enterpriseSourceLotId)
      .where(sql`${t.enterpriseSourceLotId} IS NOT NULL`),
    index("wallet_lots_transfer_origin_idx")
      .on(t.transferOriginLotId)
      .where(sql`${t.transferOriginLotId} IS NOT NULL`),
    foreignKey({ columns: [t.transferOriginLotId], foreignColumns: [t.id] }),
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
    createdAt: pgTimestamptz("created_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    check("enterprise_settlement_overruns_authorized_atoms_check", sql`${t.authorizedAtoms} >= 0`),
    check("enterprise_settlement_overruns_check", sql`${t.actualAtoms} > ${t.authorizedAtoms}`),
  ],
);
