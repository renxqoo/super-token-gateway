import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  numeric,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { pgJsonb, pgTimestamptz } from "./schema-catalog.ts";
import type { ResolveRequestInput, ResolveSupplierAttemptInput } from "./types.ts";
type MeteringOperation = ResolveRequestInput | ResolveSupplierAttemptInput;

export const adminAuditEvents = pgTable(
  "admin_audit_events",
  {
    requestId: uuid("request_id").notNull(),
    phase: text("phase").notNull(),
    actor: text("actor").notNull(),
    action: text("action").notNull(),
    target: text("target").notNull(),
    status: smallint("status"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (t) => [primaryKey({ columns: [t.requestId, t.phase] })],
);

export const adminAuditPending = pgTable(
  "admin_audit_pending",
  {
    requestId: uuid("request_id").primaryKey(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (t) => [index("admin_audit_pending_created_idx").on(t.createdAt)],
);

export const billingMeteringDecisions = pgTable(
  "billing_metering_decisions",
  {
    requestId: uuid("request_id").notNull(),
    sequence: integer("sequence").notNull(),
    attemptId: uuid("attempt_id").notNull(),
    recordedAt: pgTimestamptz("recorded_at")
      .notNull()
      .default(sql`clock_timestamp()`),
    decision: pgJsonb<Record<string, unknown>>("decision").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.requestId, t.sequence] }),
    check("billing_metering_decisions_sequence_check", sql`${t.sequence}>0`),
  ],
);
export const billingMeteringOperations = pgTable(
  "billing_metering_operations",
  {
    requestId: uuid("request_id").notNull(),
    operationId: uuid("operation_id").notNull(),
    actor: text("actor").notNull(),
    action: text("action").$type<MeteringOperation["action"]>().notNull(),
    evidenceRef: text("evidence_ref").notNull(),
    expectedSequence: integer("expected_sequence").notNull(),
    scope: text("scope").$type<NonNullable<ResolveRequestInput["scope"]>>(),
    payload: pgJsonb<MeteringOperation>("payload").notNull(),
    result: text("result").notNull(),
    recordedAt: pgTimestamptz("recorded_at")
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (t) => [primaryKey({ columns: [t.requestId, t.operationId] })],
);

export const tokenizerBoundViolations = pgTable(
  "tokenizer_bound_violations",
  {
    proofId: text("proof_id").primaryKey(),
    routeId: uuid("route_id").notNull(),
    pluginId: uuid("plugin_id").notNull(),
    requestId: uuid("request_id").notNull(),
    boundTokens: numeric("bound_tokens").notNull(),
    observedTokens: numeric("observed_tokens").notNull(),
    recordedAt: pgTimestamptz("recorded_at")
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (t) => [
    check(
      "tokenizer_bound_violations_quantity_check",
      sql`${t.observedTokens} > ${t.boundTokens} AND ${t.boundTokens} > 0`,
    ),
  ],
);
