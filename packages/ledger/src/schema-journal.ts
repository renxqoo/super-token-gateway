import { sql } from "drizzle-orm";
import {
  index,
  numeric,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { pgJsonb } from "./schema-catalog.ts";

export const ledgerEntries = pgTable(
  "ledger_entries",
  {
    journalId: uuid("journal_id").notNull(),
    ordinal: smallint("ordinal").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
      .notNull()
      .defaultNow(),
    side: text("side").$type<"CUSTOMER" | "SUPPLIER">().notNull(),
    entityId: uuid("entity_id").notNull(),
    requestId: uuid("request_id"),
    reference: text("reference").notNull(),
    kind: text("kind").notNull(),
    currency: text("currency").notNull(),
    account: text("account").notNull(),
    atoms: numeric("atoms", { precision: 38, scale: 0 }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.journalId, t.ordinal, t.createdAt] }),
    index("ledger_entries_entity_idx").on(t.side, t.entityId, t.createdAt),
    index("ledger_entries_request_idx").on(t.requestId),
  ],
);

export const fundingOperations = pgTable(
  "funding_operations",
  {
    id: uuid("id").primaryKey(),
    side: text("side").$type<"CUSTOMER" | "SUPPLIER">().notNull(),
    entityId: uuid("entity_id").notNull(),
    kind: text("kind").notNull(),
    externalRef: text("external_ref").notNull(),
    fingerprint: text("fingerprint").notNull(),
    amountAtoms: numeric("amount_atoms", { precision: 38, scale: 0 }).notNull(),
    currency: text("currency").notNull(),
    reason: text("reason").notNull().default(""),
    payload: pgJsonb<Record<string, unknown>>("payload")
      .notNull()
      .default(sql`'{}'::jsonb`),
    receipt: pgJsonb<Record<string, unknown>>("receipt")
      .notNull()
      .default(sql`'{}'::jsonb`),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique("funding_operations_side_entity_id_kind_external_ref_key").on(
      t.side,
      t.entityId,
      t.kind,
      t.externalRef,
    ),
    index("funding_operations_customer_adjustment_lot_idx")
      .on(t.entityId, sql`(${t.payload}->>'target_lot_id')`)
      .where(
        sql`${t.side} = 'CUSTOMER' AND ${t.kind} = 'ADJUST' AND ${t.payload} ? 'target_lot_id'`,
      ),
  ],
);
