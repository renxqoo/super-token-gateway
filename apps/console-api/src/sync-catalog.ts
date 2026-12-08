import { createUpstreamAccountSync } from "./sync-upstream-account.ts";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { GatewayError } from "@gateway/contracts";
import { maskSecret } from "./auth.ts";
import { requireChannelBinding } from "./channel-bindings.ts";
import {
  channels,
  modelCatalog,
  priceVersionSnapshots,
  pricingOverrides,
  routes,
  type ConsoleDrizzle,
} from "./db/schema.ts";
import type { GatewayClient } from "./gateway-client.ts";
import {
  createPricingTemplateSync,
  readCurrentBoundTemplatePrices,
  readLockedRouteTemplatePrices,
  stageRouteTemplatePrice,
  type RoutePriceTemplates,
} from "./sync-pricing-template.ts";
import { errMsg, isStaleRevisionError, LOCK_NS, type EntityLocker } from "./sync-state.ts";
import type { ConsoleAdmissionSync } from "./sync-admission.ts";

type ModelSettings = Omit<
  typeof modelCatalog.$inferInsert,
  | "pendingReleaseId"
  | "desiredRevision"
  | "syncedRevision"
  | "syncStatus"
  | "lastSyncError"
  | "createdAt"
  | "updatedAt"
>;

export function createConsoleCatalogSync(
  orm: ConsoleDrizzle,
  gateway: GatewayClient,
  withEntityLock: EntityLocker,
  ensureBillingAccountSynced: ConsoleAdmissionSync["ensureBillingAccountSynced"],
) {
  const accounts = createUpstreamAccountSync(gateway, withEntityLock);

  async function syncChannel(channelId: string, plainApiKey?: string) {
    const [initial] = await orm
      .select({ accountId: channels.accountId })
      .from(channels)
      .where(eq(channels.id, channelId))
      .limit(1);
    if (!initial) throw new GatewayError(404, "not_found", "Channel not found");
    await accounts.syncUpstreamAccount(initial.accountId);

    return withEntityLock(LOCK_NS.channel, channelId, async (orm) => {
      const [ch] = await orm.select().from(channels).where(eq(channels.id, channelId)).limit(1);
      if (!ch) throw new GatewayError(404, "not_found", "Channel not found");
      return applyChannel(orm, ch, plainApiKey);
    });
  }

  async function updateChannel(
    channelId: string,
    changes: Partial<
      Pick<
        typeof channels.$inferSelect,
        | "accountId"
        | "name"
        | "kind"
        | "baseUrl"
        | "rpm"
        | "concurrency"
        | "enabled"
        | "routingPolicy"
        | "adapterConfig"
      >
    >,
    plainApiKey?: string,
  ) {
    const [initial] = await orm
      .select({ accountId: channels.accountId })
      .from(channels)
      .where(eq(channels.id, channelId));
    if (!initial) throw new GatewayError(404, "not_found", "Channel not found");
    await accounts.syncUpstreamAccount(changes.accountId ?? initial.accountId);
    return withEntityLock(LOCK_NS.channel, channelId, async (orm) => {
      const [existing] = await orm.select().from(channels).where(eq(channels.id, channelId));
      if (!existing) throw new GatewayError(404, "not_found", "Channel not found");
      if (
        (existing.secretSyncPending ||
          (existing.syncedRevision === 0 && existing.providerBindingRevision === 0)) &&
        plainApiKey === undefined
      ) {
        throw new GatewayError(
          409,
          "channel_secret_pending",
          "Retry this channel update with the API key",
        );
      }
      const [changed] = await orm
        .update(channels)
        .set({
          ...changes,
          secretSyncPending: plainApiKey !== undefined,
          desiredRevision: existing.desiredRevision + 1,
          syncStatus: "PENDING",
          updatedAt: sql`now()`,
        })
        .where(eq(channels.id, channelId))
        .returning();
      try {
        return await applyChannel(orm, changed!, plainApiKey);
      } catch (err) {
        if (err instanceof GatewayError && err.status >= 400 && err.status < 500) {
          const {
            id: _id,
            createdAt: _createdAt,
            providerPluginId: _providerPluginId,
            providerBindingRevision: _providerBindingRevision,
            syncedRevision: _syncedRevision,
            ...previous
          } = existing;
          await orm
            .update(channels)
            .set({ ...previous, updatedAt: sql`now()` })
            .where(eq(channels.id, channelId));
        }
        throw err;
      }
    });
  }

  async function applyChannel(
    orm: ConsoleDrizzle,
    ch: typeof channels.$inferSelect,
    plainApiKey?: string,
  ) {
    if (ch.secretSyncPending && plainApiKey === undefined) {
      throw new GatewayError(
        409,
        "channel_secret_pending",
        "Retry this channel update with the API key",
      );
    }
    const targetRev = ch.desiredRevision;
    const isCreate = ch.syncedRevision === 0 && ch.providerBindingRevision === 0;
    try {
      const gwCh = await gateway.upsertChannel({
        id: ch.id,
        account_id: ch.accountId,
        name: ch.name,
        kind: ch.kind,
        ...(isCreate && ch.providerPluginId ? { provider_plugin_id: ch.providerPluginId } : {}),
        base_url: ch.baseUrl,
        ...(plainApiKey !== undefined ? { api_key: plainApiKey } : {}),
        rpm: ch.rpm,
        concurrency: ch.concurrency,
        enabled: ch.enabled,
        routing_policy: ch.routingPolicy,
        adapter_config: ch.adapterConfig,
        source_revision: targetRev,
      });
      const binding = requireChannelBinding(gwCh, ch.id, targetRev);
      const acceptedRev = binding.source_revision;
      const [updated] = await orm
        .update(channels)
        .set({
          ...(plainApiKey !== undefined
            ? { keyHint: maskSecret(plainApiKey), secretSyncPending: false }
            : {}),
          providerPluginId: sql`CASE WHEN ${channels.providerBindingRevision} < ${binding.config_revision}
            THEN ${binding.provider_plugin_id}::uuid ELSE ${channels.providerPluginId} END`,
          providerBindingRevision: sql`GREATEST(${channels.providerBindingRevision}, ${binding.config_revision})`,
          syncedRevision: sql`GREATEST(${channels.syncedRevision}, ${acceptedRev})`,
          syncStatus: sql`CASE WHEN ${channels.desiredRevision} <= ${acceptedRev} THEN 'SYNCED' ELSE 'PENDING' END`,
          lastSyncError: sql`CASE WHEN ${channels.desiredRevision} <= ${acceptedRev} THEN NULL ELSE ${channels.lastSyncError} END`,
          updatedAt: sql`now()`,
        })
        .where(eq(channels.id, ch.id))
        .returning();
      return updated ?? ch;
    } catch (err) {
      if (isStaleRevisionError(err)) {
        const [latest] = await orm.select().from(channels).where(eq(channels.id, ch.id)).limit(1);
        return latest ?? ch;
      }
      await orm
        .update(channels)
        .set({
          syncStatus: sql`CASE WHEN ${channels.desiredRevision} <= ${targetRev} THEN 'FAILED' ELSE 'PENDING' END`,
          lastSyncError: errMsg(err),
          updatedAt: sql`now()`,
        })
        .where(eq(channels.id, ch.id));
      throw err;
    }
  }

  const syncPricingTemplate = createPricingTemplateSync(gateway, withEntityLock, syncRoute);

  async function upsertModel(input: ModelSettings, templateId?: string) {
    const { name, adaptiveRouting, ...settings } = input;
    return withEntityLock(LOCK_NS.model, name, async (orm) => {
      const where = eq(modelCatalog.name, name);
      let [existing] = await orm.select().from(modelCatalog).where(where);
      if (existing?.pendingReleaseId)
        throw new GatewayError(409, "model_onboarding_conflict", "Model has a pending release");
      if (existing && existing.syncedRevision < existing.desiredRevision) {
        existing = await applyModel(orm, existing);
        if (existing.syncedRevision < existing.desiredRevision) {
          throw new GatewayError(409, "stale_revision", "Previous model edit is not synced");
        }
      }

      const save = async (tx: Pick<ConsoleDrizzle, "insert" | "select">) => {
        const { billingPriceId } = await readLockedRouteTemplatePrices(tx, {
          customer: templateId,
        });
        const price = await readModelPrice(tx, billingPriceId);
        if (templateId && !price)
          throw new GatewayError(500, "template_sync_error", "Template price version missing");
        const changes = {
          ...settings,
          ...(price
            ? { listPriceVersionId: price.id, listRates: price.rates, currency: price.currency }
            : {}),
          ...(adaptiveRouting !== undefined
            ? {
                adaptiveRouting:
                  adaptiveRouting === null
                    ? null
                    : sql`${JSON.stringify(adaptiveRouting)}::text::jsonb`,
              }
            : {}),
          syncStatus: "PENDING" as const,
        };
        return tx
          .insert(modelCatalog)
          .values({ name, ...changes })
          .onConflictDoUpdate({
            target: modelCatalog.name,
            set: {
              ...changes,
              desiredRevision: sql`${modelCatalog.desiredRevision} + 1`,
              updatedAt: sql`now()`,
            },
          })
          .returning();
      };
      const [saved] = templateId ? await orm.transaction(save) : await save(orm);
      try {
        return { created: !existing, model: await applyModel(orm, saved!) };
      } catch (err) {
        if (err instanceof GatewayError && err.status >= 400 && err.status < 500) {
          if (existing) {
            const { name: _name, createdAt: _createdAt, ...previous } = existing;
            await orm.transaction(async (tx) => {
              const id = previous.listPriceVersionId;
              const latest = id
                ? (await readCurrentBoundTemplatePrices(tx, [id])).get(id)
                : undefined;
              const price = await readModelPrice(tx, latest);
              await tx
                .update(modelCatalog)
                .set({
                  ...previous,
                  ...(price
                    ? {
                        listPriceVersionId: price.id,
                        listRates: price.rates,
                        currency: price.currency,
                      }
                    : {}),
                  adaptiveRouting:
                    previous.adaptiveRouting === false
                      ? sql`'false'::jsonb`
                      : previous.adaptiveRouting,
                  updatedAt: sql`now()`,
                })
                .where(where);
            });
          } else {
            await orm.delete(modelCatalog).where(where);
          }
        }
        throw err;
      }
    });
  }

  async function syncModel(modelName: string) {
    return withEntityLock(LOCK_NS.model, modelName, async (orm) => {
      const [model] = await orm.select().from(modelCatalog).where(eq(modelCatalog.name, modelName));
      if (!model) throw new GatewayError(404, "not_found", "Model not found");
      return model.pendingReleaseId ? model : applyModel(orm, model);
    });
  }

  async function applyModel(orm: ConsoleDrizzle, model: typeof modelCatalog.$inferSelect) {
    const where = eq(modelCatalog.name, model.name);
    try {
      const res = await gateway.upsertModel({
        name: model.name,
        operations: model.operations,
        routing_strategy: model.routingStrategy,
        adaptive_routing: model.adaptiveRouting,
        max_output_tokens: model.maxOutputTokens,
        enabled: model.enabled,
        source_revision: model.desiredRevision,
        expected_source_revision: model.syncedRevision,
      });
      const [updated] = await orm
        .update(modelCatalog)
        .set({
          syncedRevision: Math.max(
            model.desiredRevision,
            res.source_revision ?? model.desiredRevision,
          ),
          syncStatus: "SYNCED",
          lastSyncError: null,
          updatedAt: sql`now()`,
        })
        .where(where)
        .returning();
      return updated!;
    } catch (err) {
      if (isStaleRevisionError(err)) return model;
      await orm
        .update(modelCatalog)
        .set({ syncStatus: "FAILED", lastSyncError: errMsg(err), updatedAt: sql`now()` })
        .where(where);
      throw err;
    }
  }

  async function syncRoute(routeId: string, refreshTemplate = true) {
    return withEntityLock(LOCK_NS.route, routeId.toLowerCase(), async (orm) => {
      let [route] = await orm.select().from(routes).where(eq(routes.id, routeId));
      if (!route) throw new GatewayError(404, "not_found", "Route not found");
      if (route.pendingReleaseId) return route;
      if (route.syncStatus !== "SYNCED") route = await applyRoute(orm, route);
      if (!refreshTemplate || route.syncStatus !== "SYNCED") return route;
      const pending = await stageRouteTemplatePrice(orm, route);
      return pending ? applyRoute(orm, pending) : route;
    });
  }

  async function updateRoute(
    routeId: string,
    changes: Partial<
      Pick<
        typeof routes.$inferSelect,
        | "channelId"
        | "upstreamModel"
        | "operations"
        | "priority"
        | "weight"
        | "billingPriceId"
        | "costVersionId"
        | "requestPolicy"
        | "adapterOverrides"
        | "retryPolicy"
        | "enabled"
      >
    >,
    templates: RoutePriceTemplates,
    expectedRevision?: number,
  ) {
    return withEntityLock(LOCK_NS.route, routeId.toLowerCase(), async (orm, lock) => {
      const [binding] = await orm
        .select({ billingPriceId: routes.billingPriceId, costVersionId: routes.costVersionId })
        .from(routes)
        .where(eq(routes.id, routeId));
      if (!binding) throw new GatewayError(404, "not_found", "Route not found");
      const priceIds = [
        binding.billingPriceId,
        binding.costVersionId,
        changes.billingPriceId,
        changes.costVersionId,
      ].filter((id): id is string => typeof id === "string");
      const referenced = await orm
        .selectDistinct({ templateId: priceVersionSnapshots.templateId })
        .from(priceVersionSnapshots)
        .where(inArray(priceVersionSnapshots.id, priceIds));
      const templateIds = new Set([
        templates.customer,
        templates.supplier,
        ...referenced.map(({ templateId }) => templateId),
      ]);
      for (const id of [...templateIds]
        .filter((id): id is string => typeof id === "string")
        .sort()) {
        await lock(LOCK_NS.template, id);
      }
      let [existing] = await orm.select().from(routes).where(eq(routes.id, routeId));
      if (!existing) throw new GatewayError(404, "not_found", "Route not found");
      if (expectedRevision !== undefined && existing.desiredRevision !== expectedRevision)
        throw new GatewayError(409, "route_release_conflict", "Route changed since it was read");
      if (existing.pendingReleaseId)
        throw new GatewayError(409, "route_release_conflict", "Route has a pending release");
      if (existing.syncedRevision < existing.desiredRevision) {
        existing = await applyRoute(orm, existing);
        if (existing.syncedRevision < existing.desiredRevision) {
          throw new GatewayError(409, "stale_revision", "Previous route edit is not synced");
        }
      }
      const [changed] = await orm.transaction(async (tx) => {
        const prices = await readLockedRouteTemplatePrices(tx, templates);
        return tx
          .update(routes)
          .set({
            ...changes,
            ...prices,
            desiredRevision: existing.desiredRevision + 1,
            syncStatus: "PENDING",
            updatedAt: sql`now()`,
          })
          .where(
            and(
              eq(routes.id, routeId),
              eq(routes.desiredRevision, existing.desiredRevision),
              isNull(routes.pendingReleaseId),
            ),
          )
          .returning();
      });
      if (!changed)
        throw new GatewayError(
          409,
          "route_release_conflict",
          "Route changed or has a pending release",
        );
      try {
        return await applyRoute(orm, changed);
      } catch (err) {
        if (err instanceof GatewayError && err.status >= 400 && err.status < 500) {
          const {
            id: _id,
            createdAt: _createdAt,
            syncedRevision: _syncedRevision,
            ...previous
          } = existing;
          await orm
            .update(routes)
            .set({ ...previous, updatedAt: sql`now()` })
            .where(
              and(
                eq(routes.id, routeId),
                eq(routes.desiredRevision, changed.desiredRevision),
                isNull(routes.pendingReleaseId),
              ),
            );
        }
        throw err;
      }
    });
  }

  async function applyRoute(orm: ConsoleDrizzle, r: typeof routes.$inferSelect) {
    const targetRev = r.desiredRevision;
    const attempt = and(
      eq(routes.id, r.id),
      eq(routes.syncedRevision, r.syncedRevision),
      eq(routes.desiredRevision, targetRev),
      isNull(routes.pendingReleaseId),
    );
    try {
      const res = await gateway.upsertRoute({
        id: r.id,
        model_name: r.modelName,
        channel_id: r.channelId,
        upstream_model: r.upstreamModel,
        operations: r.operations,
        priority: r.priority,
        weight: r.weight,
        billing_price_id: r.billingPriceId,
        cost_version_id: r.costVersionId,
        request_policy: r.requestPolicy,
        adapter_overrides: r.adapterOverrides,
        retry_policy: r.retryPolicy,
        enabled: r.enabled,
        source_revision: targetRev,
        expected_source_revision: r.syncedRevision,
      });
      const [updated] = await orm
        .update(routes)
        .set({
          syncedRevision: Math.max(targetRev, res.source_revision ?? targetRev),
          templatePriceSync: false,
          syncStatus: "SYNCED",
          lastSyncError: null,
          updatedAt: sql`now()`,
        })
        .where(attempt)
        .returning();
      return updated ?? r;
    } catch (err) {
      if (isStaleRevisionError(err)) {
        const [latest] = await orm.select().from(routes).where(eq(routes.id, r.id)).limit(1);
        return latest ?? r;
      }
      await orm
        .update(routes)
        .set({ syncStatus: "FAILED", lastSyncError: errMsg(err), updatedAt: sql`now()` })
        .where(attempt);
      throw err;
    }
  }

  async function syncPricingOverride(overrideId: string) {
    const [initial] = await orm
      .select({
        billingAccountId: pricingOverrides.billingAccountId,
        modelName: pricingOverrides.modelName,
        operation: pricingOverrides.operation,
      })
      .from(pricingOverrides)
      .where(eq(pricingOverrides.id, overrideId));
    if (!initial) throw new GatewayError(404, "not_found", "Pricing override not found");
    const billingAccount = await ensureBillingAccountSynced(initial.billingAccountId);
    const lockKey = JSON.stringify([
      initial.billingAccountId,
      initial.modelName,
      initial.operation,
    ]);
    return withEntityLock(LOCK_NS.override, lockKey, async (orm) => {
      const [override] = await orm
        .select()
        .from(pricingOverrides)
        .where(eq(pricingOverrides.id, overrideId));
      if (!override) throw new GatewayError(404, "not_found", "Pricing override not found");
      return applyPricingOverride(orm, billingAccount.gatewayBillingAccountId, override);
    });
  }

  async function upsertPricingOverride(
    input: Pick<
      typeof pricingOverrides.$inferSelect,
      | "billingAccountId"
      | "modelName"
      | "operation"
      | "overrideKind"
      | "billingPriceId"
      | "multiplierNumerator"
      | "multiplierDenominator"
      | "enabled"
    >,
  ) {
    const billingAccount = await ensureBillingAccountSynced(input.billingAccountId);
    const lockKey = JSON.stringify([input.billingAccountId, input.modelName, input.operation]);
    return withEntityLock(LOCK_NS.override, lockKey, async (orm) => {
      const [previous] = await orm
        .select()
        .from(pricingOverrides)
        .where(
          and(
            eq(pricingOverrides.billingAccountId, input.billingAccountId),
            eq(pricingOverrides.modelName, input.modelName),
            eq(pricingOverrides.operation, input.operation),
          ),
        );
      const [changed] = previous
        ? await orm
            .update(pricingOverrides)
            .set({
              ...input,
              desiredRevision: previous.desiredRevision + 1,
              syncStatus: "PENDING",
              updatedAt: sql`now()`,
            })
            .where(eq(pricingOverrides.id, previous.id))
            .returning()
        : await orm
            .insert(pricingOverrides)
            .values({ ...input, id: crypto.randomUUID() })
            .returning();
      try {
        return await applyPricingOverride(orm, billingAccount.gatewayBillingAccountId, changed!);
      } catch (err) {
        if (err instanceof GatewayError && err.status >= 400 && err.status < 500) {
          if (previous) {
            const {
              id: _id,
              createdAt: _createdAt,
              syncedRevision: _syncedRevision,
              ...snapshot
            } = previous;
            await orm
              .update(pricingOverrides)
              .set({ ...snapshot, updatedAt: sql`now()` })
              .where(eq(pricingOverrides.id, previous.id));
          } else {
            await orm.delete(pricingOverrides).where(eq(pricingOverrides.id, changed!.id));
          }
        }
        throw err;
      }
    });
  }

  async function applyPricingOverride(
    orm: ConsoleDrizzle,
    gatewayBillingAccountId: string,
    o: typeof pricingOverrides.$inferSelect,
  ) {
    const targetRev = o.desiredRevision;
    try {
      const res = await gateway.upsertPricingOverride({
        id: o.id,
        billing_account_id: gatewayBillingAccountId,
        model_name: o.modelName,
        operation: o.operation,
        override_kind: o.overrideKind,
        billing_price_id: o.billingPriceId,
        multiplier_numerator: o.multiplierNumerator,
        multiplier_denominator: o.multiplierDenominator,
        enabled: o.enabled,
        source_revision: targetRev,
      });
      const acceptedRev = Math.max(targetRev, res.source_revision ?? targetRev);
      const [updated] = await orm
        .update(pricingOverrides)
        .set({
          syncedRevision: sql`GREATEST(${pricingOverrides.syncedRevision}, ${acceptedRev})`,
          syncStatus: sql`CASE WHEN ${pricingOverrides.desiredRevision} <= ${acceptedRev} THEN 'SYNCED' ELSE 'PENDING' END`,
          lastSyncError: sql`CASE WHEN ${pricingOverrides.desiredRevision} <= ${acceptedRev} THEN NULL ELSE ${pricingOverrides.lastSyncError} END`,
          updatedAt: sql`now()`,
        })
        .where(eq(pricingOverrides.id, o.id))
        .returning();
      return updated ?? o;
    } catch (err) {
      if (isStaleRevisionError(err)) {
        const [latest] = await orm
          .select()
          .from(pricingOverrides)
          .where(eq(pricingOverrides.id, o.id))
          .limit(1);
        return latest ?? o;
      }
      await orm
        .update(pricingOverrides)
        .set({
          syncStatus: sql`CASE WHEN ${pricingOverrides.desiredRevision} <= ${targetRev} THEN 'FAILED' ELSE 'PENDING' END`,
          lastSyncError: errMsg(err),
          updatedAt: sql`now()`,
        })
        .where(eq(pricingOverrides.id, o.id));
      throw err;
    }
  }

  return {
    ...accounts,
    syncChannel,
    updateChannel,
    syncPricingTemplate,
    upsertModel,
    syncModel,
    syncRoute,
    updateRoute,
    syncPricingOverride,
    upsertPricingOverride,
  };
}

export type ConsoleCatalogSync = ReturnType<typeof createConsoleCatalogSync>;

async function readModelPrice(tx: Pick<ConsoleDrizzle, "select">, id?: string) {
  if (!id) return undefined;
  const [price] = await tx
    .select({
      id: priceVersionSnapshots.id,
      rates: priceVersionSnapshots.rates,
      currency: priceVersionSnapshots.currency,
    })
    .from(priceVersionSnapshots)
    .where(eq(priceVersionSnapshots.id, id));
  return price;
}
