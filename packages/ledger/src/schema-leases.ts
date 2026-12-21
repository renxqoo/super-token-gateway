import { sql } from "drizzle-orm";
import { check, index, numeric, pgTable, smallint, text, uuid } from "drizzle-orm/pg-core";
import {
  apiKeys,
  billingAccounts,
  pgJsonb,
  pgTimestamptz,
  upstreamAccounts,
} from "./schema-catalog.ts";
import { wallets } from "./schema-wallets.ts";
import type { LeaseLotAllocation, SpendLimitWindow } from "./types.ts";

export const walletLeases = pgTable(
  "wallet_leases",
  {
    id: uuid("id").primaryKey(),
    nodeId: text("node_id").notNull(),
    walletId: uuid("wallet_id")
      .notNull()
      .references(() => wallets.id),
    currency: text("currency").notNull(),
    lotAllocations: pgJsonb<LeaseLotAllocation[]>("lot_allocations")
      .notNull()
      .default(sql`'[]'::jsonb`),
    remainingAtoms: numeric("remaining_atoms", { precision: 38, scale: 0 }).notNull(),
    spentAtoms: numeric("spent_atoms", { precision: 38, scale: 0 }).notNull().default("0"),
    spentLotId: uuid("spent_lot_id"),
    earliestLotExpiresAt: pgTimestamptz("earliest_lot_expires_at"),
    state: text("state").$type<"ACTIVE" | "CLOSED">().notNull().default("ACTIVE"),
    expiresAt: pgTimestamptz("expires_at").notNull(),
    createdAt: pgTimestamptz("created_at")
      .notNull()
      .default(sql`now()`),
    updatedAt: pgTimestamptz("updated_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    index("wallet_leases_active_idx").on(t.expiresAt),
    index("wallet_leases_wallet_idx").on(t.walletId),
  ],
);

export const supplierLeases = pgTable(
  "supplier_leases",
  {
    id: uuid("id").primaryKey(),
    nodeId: text("node_id").notNull(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => upstreamAccounts.id),
    currency: text("currency").notNull(),
    cell: smallint("cell").notNull(),
    remainingAtoms: numeric("remaining_atoms", { precision: 38, scale: 0 }).notNull(),
    spentAtoms: numeric("spent_atoms", { precision: 38, scale: 0 }).notNull().default("0"),
    state: text("state").$type<"ACTIVE" | "CLOSED">().notNull().default("ACTIVE"),
    expiresAt: pgTimestamptz("expires_at").notNull(),
    createdAt: pgTimestamptz("created_at")
      .notNull()
      .default(sql`now()`),
    updatedAt: pgTimestamptz("updated_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    index("supplier_leases_active_idx").on(t.expiresAt),
    index("supplier_leases_account_active_idx").on(t.accountId, t.currency, t.cell),
  ],
);

export const apiKeyLeases = pgTable(
  "api_key_leases",
  {
    id: uuid("id").primaryKey(),
    nodeId: text("node_id").notNull(),
    apiKeyId: uuid("api_key_id")
      .notNull()
      .references(() => apiKeys.id, { onDelete: "cascade" }),
    billingAccountId: uuid("billing_account_id")
      .notNull()
      .references(() => billingAccounts.id, { onDelete: "cascade" }),
    spendLimitWindow: text("spend_limit_window").$type<SpendLimitWindow>().notNull(),
    windowStart: pgTimestamptz("window_start").notNull(),
    windowExpiresAt: pgTimestamptz("window_expires_at"),
    remainingAtoms: numeric("remaining_atoms", { precision: 38, scale: 0 }).notNull(),
    spentAtoms: numeric("spent_atoms", { precision: 38, scale: 0 }).notNull().default("0"),
    state: text("state").$type<"ACTIVE" | "CLOSED">().notNull().default("ACTIVE"),
    expiresAt: pgTimestamptz("expires_at").notNull(),
    createdAt: pgTimestamptz("created_at")
      .notNull()
      .default(sql`now()`),
    updatedAt: pgTimestamptz("updated_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    index("api_key_leases_active_key_idx")
      .on(t.apiKeyId)
      .where(sql`${t.state} = 'ACTIVE'`),
    index("api_key_leases_active_expiry_idx")
      .on(t.expiresAt, t.id)
      .where(sql`${t.state} = 'ACTIVE'`),
    index("api_key_leases_active_node_idx")
      .on(t.nodeId)
      .where(sql`${t.state} = 'ACTIVE'`),
    check(
      "api_key_leases_closed_zero_check",
      sql`${t.state} = 'ACTIVE' OR (${t.remainingAtoms} = 0 AND ${t.spentAtoms} = 0)`,
    ),
  ],
);
