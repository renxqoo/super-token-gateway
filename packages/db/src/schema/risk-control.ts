import { sql } from "drizzle-orm";
import { bigint, check, index, integer, pgTable, text, unique, uuid } from "drizzle-orm/pg-core";
import { models } from "./catalog.ts";
import { type RateLimitOverrideScope, pgTimestamptz } from "./columns.ts";
import { apiKeys, organizations } from "./identity.ts";

export const rateLimitOverrides = pgTable(
  "rate_limit_overrides",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    scopeType: text("scope_type").$type<RateLimitOverrideScope>().notNull(),
    scopeId: uuid("scope_id").notNull(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    apiKeyId: uuid("api_key_id").references(() => apiKeys.id, { onDelete: "cascade" }),
    modelId: uuid("model_id")
      .notNull()
      .references(() => models.id, { onDelete: "cascade" }),
    rpmLimit: integer("rpm_limit"),
    tpmLimit: bigint("tpm_limit", { mode: "bigint" }),
    maxConcurrency: integer("max_concurrency"),
    createdAt: pgTimestamptz("created_at")
      .notNull()
      .default(sql`now()`),
    updatedAt: pgTimestamptz("updated_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    unique("rate_limit_overrides_scope_model_uidx").on(t.scopeType, t.scopeId, t.modelId),
    index("rate_limit_overrides_org_scope_idx").on(t.organizationId, t.scopeType),
    index("rate_limit_overrides_model_idx").on(t.modelId),
    check("rate_limit_overrides_scope_type_check", sql`${t.scopeType} IN ('ORG', 'API_KEY')`),
    check(
      "rate_limit_overrides_scope_ref_check",
      sql`(${t.scopeType} = 'ORG' AND ${t.apiKeyId} IS NULL AND ${t.scopeId} = ${t.organizationId}) OR (${t.scopeType} = 'API_KEY' AND ${t.apiKeyId} IS NOT NULL AND ${t.scopeId} = ${t.apiKeyId})`,
    ),
    check(
      "rate_limit_overrides_any_limit_check",
      sql`${t.rpmLimit} IS NOT NULL OR ${t.tpmLimit} IS NOT NULL OR ${t.maxConcurrency} IS NOT NULL`,
    ),
    check(
      "rate_limit_overrides_rpm_limit_check",
      sql`${t.rpmLimit} IS NULL OR (${t.scopeType} = 'ORG' AND ${t.rpmLimit} >= 0) OR (${t.scopeType} = 'API_KEY' AND ${t.rpmLimit} >= 1)`,
    ),
    check(
      "rate_limit_overrides_tpm_limit_check",
      sql`${t.tpmLimit} IS NULL OR (${t.scopeType} = 'ORG' AND ${t.tpmLimit} >= 0) OR (${t.scopeType} = 'API_KEY' AND ${t.tpmLimit} >= 1)`,
    ),
    check(
      "rate_limit_overrides_max_concurrency_check",
      sql`${t.maxConcurrency} IS NULL OR (${t.scopeType} = 'ORG' AND ${t.maxConcurrency} >= 0) OR (${t.scopeType} = 'API_KEY' AND ${t.maxConcurrency} >= 1)`,
    ),
  ],
);
