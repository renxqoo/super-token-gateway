import { and, eq, gt, isNotNull, lt, ne, or } from "drizzle-orm";
import {
  apiKeyRecords,
  billingAccountCreditPolicies,
  billingAccounts,
  channels,
  modelCatalog,
  organizations,
  pricingOverrides,
  pricingTemplates,
  routes,
  upstreamAccounts,
  type ConsoleDrizzle,
} from "./db/schema.ts";

export type PendingSyncEntityType =
  | "organization"
  | "billing_account"
  | "upstream_account"
  | "channel"
  | "model"
  | "route"
  | "pricing_template"
  | "pricing_override"
  | "api_key"
  | "credit_policy";

export type PendingSyncItem = {
  entity_type: PendingSyncEntityType;
  entity_id: string;
  name: string;
  sync_status: "PENDING" | "FAILED" | "CONFLICT";
  last_sync_error: string | null;
  updated_at: string;
};

const statusRank: Record<PendingSyncItem["sync_status"], number> = {
  FAILED: 0,
  CONFLICT: 1,
  PENDING: 2,
};

export async function listPendingSyncItems(
  orm: ConsoleDrizzle,
  options?: {
    entityType?: PendingSyncEntityType;
    syncStatus?: "PENDING" | "FAILED" | "CONFLICT";
    limit?: number;
    offset?: number;
  },
): Promise<{
  items: PendingSyncItem[];
  total: number;
  failed_count: number;
  pending_count: number;
}> {
  const [
    orgs,
    accounts,
    upstreams,
    channelRows,
    models,
    routeRows,
    templates,
    overrides,
    keys,
    creditPolicies,
  ] = await Promise.all([
    orm
      .select({
        id: organizations.id,
        name: organizations.name,
        updatedAt: organizations.updatedAt,
      })
      .from(organizations)
      .where(lt(organizations.inferenceSyncedRevision, organizations.inferenceRevision)),
    orm
      .select({
        id: billingAccounts.id,
        name: billingAccounts.name,
        syncStatus: billingAccounts.syncStatus,
        lastSyncError: billingAccounts.lastSyncError,
        updatedAt: billingAccounts.updatedAt,
      })
      .from(billingAccounts)
      .where(
        and(
          ne(billingAccounts.syncStatus, "SYNCED"),
          or(
            ne(billingAccounts.syncStatus, "PENDING"),
            eq(billingAccounts.gatewaySynced, true),
            eq(billingAccounts.enterpriseManaged, true),
            gt(billingAccounts.desiredRevision, 1),
            isNotNull(billingAccounts.lastSyncError),
          ),
        ),
      ),
    orm
      .select({
        id: upstreamAccounts.id,
        name: upstreamAccounts.name,
        syncStatus: upstreamAccounts.syncStatus,
        lastSyncError: upstreamAccounts.lastSyncError,
        updatedAt: upstreamAccounts.updatedAt,
      })
      .from(upstreamAccounts)
      .where(ne(upstreamAccounts.syncStatus, "SYNCED")),
    orm
      .select({
        id: channels.id,
        name: channels.name,
        syncStatus: channels.syncStatus,
        lastSyncError: channels.lastSyncError,
        updatedAt: channels.updatedAt,
      })
      .from(channels)
      .where(ne(channels.syncStatus, "SYNCED")),
    orm
      .select({
        name: modelCatalog.name,
        displayName: modelCatalog.displayName,
        syncStatus: modelCatalog.syncStatus,
        lastSyncError: modelCatalog.lastSyncError,
        updatedAt: modelCatalog.updatedAt,
      })
      .from(modelCatalog)
      .where(ne(modelCatalog.syncStatus, "SYNCED")),
    orm
      .select({
        id: routes.id,
        modelName: routes.modelName,
        upstreamModel: routes.upstreamModel,
        syncStatus: routes.syncStatus,
        lastSyncError: routes.lastSyncError,
        updatedAt: routes.updatedAt,
      })
      .from(routes)
      .where(ne(routes.syncStatus, "SYNCED")),
    orm
      .select({
        id: pricingTemplates.id,
        name: pricingTemplates.name,
        syncStatus: pricingTemplates.syncStatus,
        lastSyncError: pricingTemplates.lastSyncError,
        updatedAt: pricingTemplates.updatedAt,
      })
      .from(pricingTemplates)
      .where(ne(pricingTemplates.syncStatus, "SYNCED")),
    orm
      .select({
        id: pricingOverrides.id,
        modelName: pricingOverrides.modelName,
        operation: pricingOverrides.operation,
        syncStatus: pricingOverrides.syncStatus,
        lastSyncError: pricingOverrides.lastSyncError,
        updatedAt: pricingOverrides.updatedAt,
      })
      .from(pricingOverrides)
      .where(ne(pricingOverrides.syncStatus, "SYNCED")),
    orm
      .select({
        id: apiKeyRecords.id,
        name: apiKeyRecords.name,
        syncStatus: apiKeyRecords.syncStatus,
        lastSyncError: apiKeyRecords.lastSyncError,
        updatedAt: apiKeyRecords.updatedAt,
      })
      .from(apiKeyRecords)
      .where(ne(apiKeyRecords.syncStatus, "SYNCED")),
    orm
      .select({
        billingAccountId: billingAccountCreditPolicies.billingAccountId,
        syncStatus: billingAccountCreditPolicies.syncStatus,
        lastSyncError: billingAccountCreditPolicies.lastSyncError,
        updatedAt: billingAccountCreditPolicies.updatedAt,
      })
      .from(billingAccountCreditPolicies)
      .where(ne(billingAccountCreditPolicies.syncStatus, "SYNCED")),
  ]);

  const items: PendingSyncItem[] = [
    ...orgs.map((row) => ({
      entity_type: "organization" as const,
      entity_id: row.id,
      name: row.name,
      sync_status: "PENDING" as const,
      last_sync_error: null,
      updated_at: row.updatedAt.toISOString(),
    })),
    ...accounts.map((row) => ({
      entity_type: "billing_account" as const,
      entity_id: row.id,
      name: row.name,
      sync_status: row.syncStatus as "PENDING" | "FAILED",
      last_sync_error: row.lastSyncError,
      updated_at: row.updatedAt.toISOString(),
    })),
    ...upstreams.map((row) => ({
      entity_type: "upstream_account" as const,
      entity_id: row.id,
      name: row.name,
      sync_status: row.syncStatus as "PENDING" | "FAILED",
      last_sync_error: row.lastSyncError,
      updated_at: row.updatedAt.toISOString(),
    })),
    ...channelRows.map((row) => ({
      entity_type: "channel" as const,
      entity_id: row.id,
      name: row.name,
      sync_status: row.syncStatus as "PENDING" | "FAILED",
      last_sync_error: row.lastSyncError,
      updated_at: row.updatedAt.toISOString(),
    })),
    ...models.map((row) => ({
      entity_type: "model" as const,
      entity_id: row.name,
      name: `${row.displayName} (${row.name})`,
      sync_status: row.syncStatus as "PENDING" | "FAILED",
      last_sync_error: row.lastSyncError,
      updated_at: row.updatedAt.toISOString(),
    })),
    ...routeRows.map((row) => ({
      entity_type: "route" as const,
      entity_id: row.id,
      name: `${row.modelName} -> ${row.upstreamModel}`,
      sync_status: row.syncStatus as "PENDING" | "FAILED",
      last_sync_error: row.lastSyncError,
      updated_at: row.updatedAt.toISOString(),
    })),
    ...templates.map((row) => ({
      entity_type: "pricing_template" as const,
      entity_id: row.id,
      name: row.name,
      sync_status: row.syncStatus as "PENDING" | "FAILED",
      last_sync_error: row.lastSyncError,
      updated_at: row.updatedAt.toISOString(),
    })),
    ...overrides.map((row) => ({
      entity_type: "pricing_override" as const,
      entity_id: row.id,
      name: `${row.modelName} (${row.operation})`,
      sync_status: row.syncStatus as "PENDING" | "FAILED",
      last_sync_error: row.lastSyncError,
      updated_at: row.updatedAt.toISOString(),
    })),
    ...keys.map((row) => ({
      entity_type: "api_key" as const,
      entity_id: row.id,
      name: row.name,
      sync_status: row.syncStatus as "PENDING" | "FAILED",
      last_sync_error: row.lastSyncError,
      updated_at: row.updatedAt.toISOString(),
    })),
    ...creditPolicies.map((row) => ({
      entity_type: "credit_policy" as const,
      entity_id: row.billingAccountId,
      name: row.billingAccountId,
      sync_status: row.syncStatus as "PENDING" | "FAILED" | "CONFLICT",
      last_sync_error: row.lastSyncError,
      updated_at: row.updatedAt.toISOString(),
    })),
  ];

  items.sort((a, b) => {
    const rankDiff = statusRank[a.sync_status] - statusRank[b.sync_status];
    if (rankDiff !== 0) return rankDiff;
    return b.updated_at.localeCompare(a.updated_at);
  });

  const failedCount = items.filter(
    (item) => item.sync_status === "FAILED" || item.sync_status === "CONFLICT",
  ).length;
  const pendingCount = items.length - failedCount;
  const filtered = items.filter((item) => {
    if (options?.entityType && item.entity_type !== options.entityType) return false;
    if (options?.syncStatus && item.sync_status !== options.syncStatus) return false;
    return true;
  });
  const sliced =
    options?.limit !== undefined
      ? filtered.slice(options.offset ?? 0, (options.offset ?? 0) + options.limit)
      : filtered;
  return {
    items: sliced,
    total: filtered.length,
    failed_count: failedCount,
    pending_count: pendingCount,
  };
}
