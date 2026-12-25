import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import {
  type AlertDeliveryChannel,
  type AlertDeliveryStatus,
  type AlertRuleKind,
  type MailJobStatus,
  type MailJobTemplate,
  type UsageMonitorRuleCode,
  type UsageMonitorSeverity,
  type UsageMonitorStatus,
  pgJsonb,
  pgTimestamptz,
} from "./columns.ts";
import { apiKeys, organizations, users } from "./identity.ts";

export const alertRules = pgTable(
  "alert_rules",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    kind: text("kind").$type<AlertRuleKind>().notNull(),
    thresholdAtoms: bigint("threshold_atoms", { mode: "bigint" }).notNull(),
    webhookUrl: text("webhook_url"),
    notifyEmail: text("notify_email"),
    cooldownSeconds: integer("cooldown_seconds").notNull().default(3600),
    enabled: boolean("enabled").notNull().default(true),
    lastTriggeredAt: pgTimestamptz("last_triggered_at"),
    createdAt: pgTimestamptz("created_at")
      .notNull()
      .default(sql`now()`),
    updatedAt: pgTimestamptz("updated_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    index("alert_rules_org_idx").on(t.organizationId, t.createdAt),
    index("alert_rules_enabled_idx")
      .on(t.enabled)
      .where(sql`${t.enabled}`),
    check("alert_rules_kind_check", sql`${t.kind} IN ('LOW_BALANCE', 'DAILY_SPEND', 'ERROR_RATE')`),
    check("alert_rules_threshold_check", sql`${t.thresholdAtoms} >= 0`),
    check(
      "alert_rules_error_rate_bounds_check",
      sql`${t.kind} <> 'ERROR_RATE' OR ${t.thresholdAtoms} <= 10000`,
    ),
    check(
      "alert_rules_target_check",
      sql`${t.webhookUrl} IS NOT NULL OR ${t.notifyEmail} IS NOT NULL`,
    ),
    check(
      "alert_rules_cooldown_check",
      sql`${t.cooldownSeconds} >= 60 AND ${t.cooldownSeconds} <= 604800`,
    ),
  ],
);

export const alertDeliveries = pgTable(
  "alert_deliveries",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    ruleId: uuid("rule_id")
      .notNull()
      .references(() => alertRules.id, { onDelete: "cascade" }),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    channel: text("channel").$type<AlertDeliveryChannel>().notNull(),
    status: text("status").$type<AlertDeliveryStatus>().notNull().default("PENDING"),
    payload: pgJsonb<Record<string, unknown>>("payload")
      .notNull()
      .default(sql`'{}'::jsonb`),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: pgTimestamptz("next_attempt_at")
      .notNull()
      .default(sql`now()`),
    lastHttpStatus: integer("last_http_status"),
    lastError: text("last_error"),
    createdAt: pgTimestamptz("created_at")
      .notNull()
      .default(sql`now()`),
    deliveredAt: pgTimestamptz("delivered_at"),
  },
  (t) => [
    index("alert_deliveries_org_created_idx").on(t.organizationId, t.createdAt),
    index("alert_deliveries_pending_idx")
      .on(t.nextAttemptAt)
      .where(sql`${t.status} = 'PENDING'`),
    check("alert_deliveries_channel_check", sql`${t.channel} IN ('WEBHOOK', 'EMAIL')`),
    check("alert_deliveries_status_check", sql`${t.status} IN ('PENDING', 'DELIVERED', 'FAILED')`),
    check("alert_deliveries_payload_check", sql`jsonb_typeof(${t.payload}) = 'object'`),
    check("alert_deliveries_attempts_check", sql`${t.attempts} >= 0`),
    check(
      "alert_deliveries_http_status_check",
      sql`${t.lastHttpStatus} IS NULL OR (${t.lastHttpStatus} >= 100 AND ${t.lastHttpStatus} <= 599)`,
    ),
  ],
);

export const usageMonitorFindings = pgTable(
  "usage_monitor_findings",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    apiKeyId: uuid("api_key_id").references(() => apiKeys.id, { onDelete: "set null" }),
    ruleCode: text("rule_code").$type<UsageMonitorRuleCode>().notNull(),
    severity: text("severity").$type<UsageMonitorSeverity>().notNull(),
    status: text("status").$type<UsageMonitorStatus>().notNull().default("OPEN"),
    windowStart: pgTimestamptz("window_start").notNull(),
    windowEnd: pgTimestamptz("window_end").notNull(),
    metrics: pgJsonb<Record<string, unknown>>("metrics")
      .notNull()
      .default(sql`'{}'::jsonb`),
    resolvedByUserId: uuid("resolved_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    resolvedAt: pgTimestamptz("resolved_at"),
    createdAt: pgTimestamptz("created_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    index("usage_monitor_findings_status_created_idx").on(t.status, t.createdAt),
    index("usage_monitor_findings_org_idx").on(t.organizationId, t.createdAt),
    uniqueIndex("usage_monitor_findings_dedup_uidx").on(
      t.organizationId,
      sql`coalesce(${t.apiKeyId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
      t.ruleCode,
      t.windowStart,
      t.windowEnd,
    ),
    check(
      "usage_monitor_findings_rule_code_check",
      sql`${t.ruleCode} IN ('SPEND_SPIKE', 'ERROR_BURST', 'HIGH_REJECT_RATE', 'KEY_ABUSE', 'IP_BLOCK_BURST')`,
    ),
    check(
      "usage_monitor_findings_severity_check",
      sql`${t.severity} IN ('INFO', 'WARN', 'CRITICAL')`,
    ),
    check(
      "usage_monitor_findings_status_check",
      sql`${t.status} IN ('OPEN', 'ACKNOWLEDGED', 'RESOLVED')`,
    ),
    check("usage_monitor_findings_window_check", sql`${t.windowEnd} > ${t.windowStart}`),
    check("usage_monitor_findings_metrics_check", sql`jsonb_typeof(${t.metrics}) = 'object'`),
  ],
);

export const mailJobs = pgTable(
  "mail_jobs",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    recipientEmail: text("recipient_email").notNull(),
    template: text("template").$type<MailJobTemplate>().notNull(),
    subject: text("subject").notNull(),
    payload: pgJsonb<Record<string, unknown>>("payload")
      .notNull()
      .default(sql`'{}'::jsonb`),
    status: text("status").$type<MailJobStatus>().notNull().default("PENDING"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: pgTimestamptz("next_attempt_at")
      .notNull()
      .default(sql`now()`),
    lastError: text("last_error"),
    createdAt: pgTimestamptz("created_at")
      .notNull()
      .default(sql`now()`),
    sentAt: pgTimestamptz("sent_at"),
  },
  (t) => [
    index("mail_jobs_pending_idx")
      .on(t.nextAttemptAt)
      .where(sql`${t.status} = 'PENDING'`),
    index("mail_jobs_token_hash_idx")
      .on(sql`(${t.payload}->>'token_hash')`)
      .where(sql`${t.payload} ? 'token_hash'`),
    check("mail_jobs_email_lower_check", sql`${t.recipientEmail} = lower(${t.recipientEmail})`),
    check(
      "mail_jobs_template_check",
      sql`${t.template} IN ('ORG_INVITE', 'ALERT', 'PASSWORD_RESET', 'EMAIL_VERIFY', 'ACCOUNT_ACTIVATION')`,
    ),
    check("mail_jobs_payload_check", sql`jsonb_typeof(${t.payload}) = 'object'`),
    check("mail_jobs_status_check", sql`${t.status} IN ('PENDING', 'SENT', 'FAILED')`),
    check("mail_jobs_attempts_check", sql`${t.attempts} >= 0`),
  ],
);
