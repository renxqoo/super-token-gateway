import { and, asc, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { GatewayError } from "@gateway/contracts";
import {
  modelCatalog,
  priceVersionSnapshots,
  pricingTemplates,
  routes,
  type ConsoleDrizzle,
} from "./db/schema.ts";
import type { GatewayClient } from "./gateway-client.ts";
import { errMsg, LOCK_NS, type EntityLocker } from "./sync-state.ts";

export type RoutePriceTemplates = { customer?: string | undefined; supplier?: string | undefined };

export async function readCurrentBoundTemplatePrices(
  tx: Pick<ConsoleDrizzle, "select">,
  priceIds: string[],
): Promise<Map<string, string>> {
  if (!priceIds.length) return new Map();
  const owners = tx
    .select({ id: priceVersionSnapshots.templateId })
    .from(priceVersionSnapshots)
    .where(inArray(priceVersionSnapshots.id, priceIds));
  await tx
    .select({ id: pricingTemplates.id })
    .from(pricingTemplates)
    .where(inArray(pricingTemplates.id, owners))
    .orderBy(asc(pricingTemplates.id))
    .for("share");
  const successors = await tx
    .select({ previous: priceVersionSnapshots.id, current: pricingTemplates.currentPriceVersionId })
    .from(priceVersionSnapshots)
    .innerJoin(pricingTemplates, eq(pricingTemplates.id, priceVersionSnapshots.templateId))
    .where(
      and(
        inArray(priceVersionSnapshots.id, priceIds),
        ne(priceVersionSnapshots.id, pricingTemplates.currentPriceVersionId),
      ),
    );
  return new Map(
    successors.flatMap(({ previous, current }) => (current ? [[previous, current]] : [])),
  );
}

export function staleRouteTemplatePrice(orm: Pick<ConsoleDrizzle, "select">) {
  return orm
    .select({ id: priceVersionSnapshots.id })
    .from(priceVersionSnapshots)
    .innerJoin(pricingTemplates, eq(pricingTemplates.id, priceVersionSnapshots.templateId))
    .where(
      and(
        or(
          eq(priceVersionSnapshots.id, routes.billingPriceId),
          eq(priceVersionSnapshots.id, routes.costVersionId),
        ),
        ne(priceVersionSnapshots.id, pricingTemplates.currentPriceVersionId),
      ),
    );
}

export async function stageRouteTemplatePrice(
  orm: ConsoleDrizzle,
  route: typeof routes.$inferSelect,
) {
  return orm.transaction(async (tx) => {
    const prices = await readCurrentBoundTemplatePrices(tx, [
      route.billingPriceId,
      route.costVersionId,
    ]);
    if (!prices.size) return undefined;
    const [pending] = await tx
      .update(routes)
      .set({
        billingPriceId: prices.get(route.billingPriceId) ?? route.billingPriceId,
        costVersionId: prices.get(route.costVersionId) ?? route.costVersionId,
        desiredRevision: route.syncedRevision + 1,
        templatePriceSync: true,
        syncStatus: "PENDING",
        lastSyncError: null,
        updatedAt: sql`now()`,
      })
      .where(
        and(
          eq(routes.id, route.id),
          isNull(routes.pendingReleaseId),
          eq(routes.desiredRevision, route.syncedRevision),
          eq(routes.syncedRevision, route.syncedRevision),
        ),
      )
      .returning();
    return pending;
  });
}

export async function readLockedRouteTemplatePrices(
  tx: Pick<ConsoleDrizzle, "select">,
  { customer, supplier }: RoutePriceTemplates,
): Promise<{ billingPriceId?: string; costVersionId?: string }> {
  if (!customer && !supplier) return {};
  const ids = [customer, supplier].filter((id): id is string => id !== undefined);
  const templates = await tx
    .select({ id: pricingTemplates.id, priceId: pricingTemplates.currentPriceVersionId })
    .from(pricingTemplates)
    .where(inArray(pricingTemplates.id, ids))
    .orderBy(asc(pricingTemplates.id))
    .for("share");
  const billingPriceId = templates.find(({ id }) => id === customer)?.priceId;
  const costVersionId = templates.find(({ id }) => id === supplier)?.priceId;
  if ((customer && !billingPriceId) || (supplier && !costVersionId)) {
    throw new GatewayError(500, "template_sync_error", "Template price version missing");
  }
  return {
    ...(billingPriceId ? { billingPriceId } : {}),
    ...(costVersionId ? { costVersionId } : {}),
  };
}

export function createPricingTemplateSync(
  gateway: GatewayClient,
  withEntityLock: EntityLocker,
  syncRoute: (routeId: string) => Promise<unknown>,
) {
  return async function syncPricingTemplate(templateId: string) {
    let propagatedRouteIds: string[] = [];
    const synced = await withEntityLock(LOCK_NS.template, templateId.toLowerCase(), async (orm) => {
      const [tpl] = await orm
        .select()
        .from(pricingTemplates)
        .where(eq(pricingTemplates.id, templateId))
        .limit(1);
      if (!tpl) throw new GatewayError(404, "not_found", "Pricing template not found");
      if (
        tpl.currentPriceVersionId &&
        tpl.syncStatus === "SYNCED" &&
        tpl.syncedRevision >= tpl.desiredRevision
      ) {
        return tpl;
      }
      const targetRev = tpl.desiredRevision;
      let priceId =
        tpl.pendingPriceVersionId && tpl.pendingPriceRevision === targetRev
          ? tpl.pendingPriceVersionId
          : null;
      if (!priceId) {
        priceId = crypto.randomUUID();
        await orm
          .update(pricingTemplates)
          .set({ pendingPriceVersionId: priceId, pendingPriceRevision: targetRev })
          .where(eq(pricingTemplates.id, tpl.id));
      }
      try {
        const created = await gateway.createPrice({
          id: priceId,
          side: tpl.side,
          currency: tpl.currency,
          basis: tpl.basis,
          rates: tpl.rates,
          ceilings: tpl.ceilings,
          ...(tpl.pricingSpec ? { pricing_spec: tpl.pricingSpec } : {}),
        });
        const resolvedId = created.id;
        const updated = await orm.transaction(async (tx) => {
          await tx
            .insert(priceVersionSnapshots)
            .values({
              id: resolvedId,
              templateId: tpl.id,
              side: tpl.side,
              currency: tpl.currency,
              basis: tpl.basis,
              rates: tpl.rates,
              ceilings: tpl.ceilings,
              pricingSpec: tpl.pricingSpec ?? null,
            })
            .onConflictDoNothing({ target: priceVersionSnapshots.id });
          const [row] = await tx
            .update(pricingTemplates)
            .set({
              currentPriceVersionId: resolvedId,
              pendingPriceVersionId: sql`CASE WHEN ${pricingTemplates.desiredRevision} <= ${targetRev} THEN NULL ELSE ${pricingTemplates.pendingPriceVersionId} END`,
              pendingPriceRevision: sql`CASE WHEN ${pricingTemplates.desiredRevision} <= ${targetRev} THEN NULL ELSE ${pricingTemplates.pendingPriceRevision} END`,
              syncedRevision: sql`GREATEST(${pricingTemplates.syncedRevision}, ${targetRev})`,
              syncStatus: sql`CASE WHEN ${pricingTemplates.desiredRevision} <= ${targetRev} THEN 'SYNCED' ELSE 'PENDING' END`,
              lastSyncError: sql`CASE WHEN ${pricingTemplates.desiredRevision} <= ${targetRev} THEN NULL ELSE ${pricingTemplates.lastSyncError} END`,
              updatedAt: sql`now()`,
            })
            .where(eq(pricingTemplates.id, tpl.id))
            .returning();
          propagatedRouteIds = await propagateTemplatePriceVersion(tx, tpl, resolvedId);
          return row;
        });
        return updated ?? tpl;
      } catch (err) {
        await orm
          .update(pricingTemplates)
          .set({
            syncStatus: sql`CASE WHEN ${pricingTemplates.desiredRevision} <= ${targetRev} THEN 'FAILED' ELSE 'PENDING' END`,
            lastSyncError: errMsg(err),
            updatedAt: sql`now()`,
          })
          .where(eq(pricingTemplates.id, tpl.id));
        throw err;
      }
    });
    for (const routeId of propagatedRouteIds) {
      try {
        await syncRoute(routeId);
      } catch {}
    }
    return synced;
  };
}

async function propagateTemplatePriceVersion(
  tx: Parameters<Parameters<ConsoleDrizzle["transaction"]>[0]>[0],
  tpl: typeof pricingTemplates.$inferSelect,
  resolvedId: string,
): Promise<string[]> {
  const oldSnapshots = await tx
    .select({ id: priceVersionSnapshots.id })
    .from(priceVersionSnapshots)
    .where(
      and(
        eq(priceVersionSnapshots.templateId, tpl.id),
        eq(priceVersionSnapshots.side, tpl.side),
        ne(priceVersionSnapshots.id, resolvedId),
      ),
    );
  if (oldSnapshots.length === 0) return [];
  const oldIds = oldSnapshots.map((snapshot) => snapshot.id);
  const priceCol = tpl.side === "CUSTOMER" ? routes.billingPriceId : routes.costVersionId;
  const matchedRoutes = await tx
    .select({ id: routes.id })
    .from(routes)
    .where(and(inArray(priceCol, oldIds), isNull(routes.pendingReleaseId)))
    .orderBy(asc(routes.id));
  if (tpl.side === "CUSTOMER") {
    await tx
      .update(modelCatalog)
      .set({
        listPriceVersionId: resolvedId,
        listRates: tpl.rates,
        currency: tpl.currency,
        updatedAt: sql`now()`,
      })
      .where(
        and(
          inArray(modelCatalog.listPriceVersionId, oldIds),
          isNull(modelCatalog.pendingReleaseId),
        ),
      );
  }
  return matchedRoutes.map(({ id }) => id);
}
