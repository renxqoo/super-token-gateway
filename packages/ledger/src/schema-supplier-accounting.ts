import { sql } from "drizzle-orm";
import {
  boolean,
  bigint,
  foreignKey,
  index,
  integer,
  numeric,
  pgTable,
  pgView,
  primaryKey,
  text,
  uuid,
} from "drizzle-orm/pg-core";
import { channels, pgJsonb, pgTimestamptz, upstreamAccounts } from "./schema-catalog.ts";

const supplierAccountingColumns = () => ({
  id: text("id").notNull(),
  revision: integer("revision").notNull(),
  accountId: uuid("account_id")
    .notNull()
    .references(() => upstreamAccounts.id),
  channelId: uuid("channel_id")
    .notNull()
    .references(() => channels.id),
  active: boolean("active").notNull(),
  settings: pgJsonb<Record<string, unknown>>("settings").notNull(),
  actor: text("actor").notNull(),
  createdAt: pgTimestamptz("created_at")
    .notNull()
    .default(sql`now()`),
});

export const supplierAccountingConnectionVersions = pgTable(
  "supplier_accounting_connection_versions",
  supplierAccountingColumns(),
  (table) => [primaryKey({ columns: [table.id, table.revision] })],
);

export const supplierAccountingCurrent = pgView(
  "supplier_accounting_current",
  supplierAccountingColumns(),
).existing();

export const supplierReceiptInbox = pgTable(
  "supplier_receipt_inbox",
  {
    source: text("source").notNull(),
    evidenceRef: text("evidence_ref").notNull(),
    revision: integer("revision").notNull(),
    accountId: uuid("account_id").notNull(),
    channelId: uuid("channel_id").notNull(),
    currency: text("currency").notNull(),
    providerRequestId: text("provider_request_id").notNull(),
    supplierCostAtoms: numeric("supplier_cost_atoms", { precision: 38, scale: 0 }),
    status: text("status").notNull().default("PENDING"),
    reviewReason: text("review_reason"),
    reviewRevision: integer("review_revision").notNull().default(1),
    conflictingReceipt: pgJsonb<Record<string, unknown>>("conflicting_receipt"),
    reviewHistory: pgJsonb<Record<string, unknown>[]>("review_history")
      .notNull()
      .default(sql`'[]'::jsonb`),
    receivedAt: pgTimestamptz("received_at")
      .notNull()
      .default(sql`now()`),
    nextAt: pgTimestamptz("next_at")
      .notNull()
      .default(sql`now()`),
    matchUntil: pgTimestamptz("match_until")
      .notNull()
      .default(sql`now() + interval '7 days'`),
  },
  (table) => [
    primaryKey({ columns: [table.source, table.evidenceRef] }),
    index("supplier_receipt_inbox_review_idx")
      .on(table.accountId, table.source, table.receivedAt.desc(), table.evidenceRef)
      .where(sql`${table.status} = 'REVIEW'`),
    foreignKey({
      columns: [table.source, table.revision],
      foreignColumns: [
        supplierAccountingConnectionVersions.id,
        supplierAccountingConnectionVersions.revision,
      ],
    }),
  ],
);

const sourceObservation = () => ({
  source: text("source").notNull(),
  revision: integer("revision").notNull(),
});

export const supplierAccountingPollStatus = pgTable(
  "supplier_accounting_poll_status",
  {
    ...sourceObservation(),
    cursor: text("cursor"),
    nextAt: pgTimestamptz("next_at")
      .notNull()
      .default(sql`now()`),
    status: text("status").notNull().default("READY"),
    errorCode: text("error_code"),
    attemptedAt: pgTimestamptz("attempted_at"),
    succeededAt: pgTimestamptz("succeeded_at"),
  },
  (table) => [
    primaryKey({ columns: [table.source, table.revision] }),
    foreignKey({
      columns: [table.source, table.revision],
      foreignColumns: [
        supplierAccountingConnectionVersions.id,
        supplierAccountingConnectionVersions.revision,
      ],
    }),
  ],
);

export const supplierBalanceObservations = pgTable(
  "supplier_balance_observations",
  {
    ...sourceObservation(),
    connectionRevision: bigint("connection_revision", { mode: "number" }).notNull(),
    amount: text("amount"),
    unit: text("unit"),
    observedAt: pgTimestamptz("observed_at"),
    attemptedAt: pgTimestamptz("attempted_at")
      .notNull()
      .default(sql`now()`),
    errorCode: text("error_code"),
  },
  (table) => [
    primaryKey({ columns: [table.source, table.revision] }),
    foreignKey({
      columns: [table.source, table.revision],
      foreignColumns: [
        supplierAccountingConnectionVersions.id,
        supplierAccountingConnectionVersions.revision,
      ],
    }),
  ],
);
