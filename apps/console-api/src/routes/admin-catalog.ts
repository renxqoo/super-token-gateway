import { configuredRouteCount } from "../model-availability.ts";
import { Hono, type Context } from "hono";
import {
  and,
  desc,
  eq,
  getTableColumns,
  ilike,
  or,
  sql,
  type SQL as DrizzleSQL,
} from "drizzle-orm";
import { z } from "zod";
import {
  adaptiveRoutingSchema,
  GatewayError,
  pricingSchema,
  operationListSchema,
} from "@gateway/contracts";
import type { Pricing, PricingSpec } from "@gateway/kernel";
import { SERVICE_POINTS } from "@gateway/kernel";
import { recordAuditLog } from "../auth.ts";
import {
  modelCatalog,
  priceVersionSnapshots,
  pricingOverrides,
  pricingTemplates,
  routes,
} from "../db/schema.ts";
import { readLockedRouteTemplatePrices } from "../sync-pricing-template.ts";
import {
  currencySchema,
  nonNegativeAtomsSchema,
  operationEnum,
  parseBillingAccountFilter,
  parseJsonBody,
  parseLimitOffset,
  parseUuid,
  validatePricingRates,
  type ConsoleDeps,
  type ConsoleEnv,
} from "./shared.ts";
import { createRouteSchema, updateRouteSchema } from "./admin-route-input.ts";
import { registerAdminUpstreamRoutes } from "./admin-upstream.ts";

const createPricingTemplateSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    side: z.enum(["CUSTOMER", "SUPPLIER"]),
    currency: currencySchema.default("USD"),
    basis: z
      .enum(["PROVIDER_USAGE", "REQUEST_COMPLETION", "INPUT_CHARACTERS"])
      .default("PROVIDER_USAGE"),
    rates: pricingSchema.shape.rates,
    ceilings: z.record(z.string(), nonNegativeAtomsSchema).default({}),
    pricing_spec: z.record(z.string(), z.unknown()).nullable().optional(),
  })
  .strict()
  .refine((v) => v.side === "CUSTOMER" || v.currency !== SERVICE_POINTS, {
    path: ["currency"],
    message: "Supplier prices require a currency",
  })
  .superRefine((v, ctx) => validatePricingRates(v.currency, v.rates, ctx));

const updatePricingTemplateSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    basis: z.enum(["PROVIDER_USAGE", "REQUEST_COMPLETION", "INPUT_CHARACTERS"]).optional(),
    rates: pricingSchema.shape.rates.optional(),
    ceilings: z.record(z.string(), nonNegativeAtomsSchema).optional(),
    pricing_spec: z.record(z.string(), z.unknown()).nullable().optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.rates !== undefined) validatePricingRates("USD", v.rates, ctx);
  });

const modelNameSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,149}$/);

const modelSettingsSchema = z
  .object({
    display_name: z.string().trim().min(1).max(150),
    provider_brand: z.string().trim().min(1).max(80).optional(),
    description: z.string().max(2000).optional(),
    context_length: z.number().int().min(1).max(100_000_000).nullable().optional(),
    max_output_tokens: z.number().int().min(1).max(10_000_000).optional(),
    operations: operationListSchema,
    routing_strategy: z.enum(["WEIGHTED", "ROUND_ROBIN", "LEAST_LATENCY"]).optional(),
    adaptive_routing: adaptiveRoutingSchema.optional(),
    tags: z.array(z.string().min(1).max(40)).max(32).optional(),
    market_price_version_id: z.uuid().nullable().optional(),
    is_public: z.boolean().optional(),
    enabled: z.boolean().optional(),
    catalog_metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

const createModelSchema = modelSettingsSchema.extend({ name: modelNameSchema });
const updateModelSchema = modelSettingsSchema.partial();

const multiplierIntSchema = z.string().regex(/^[1-9][0-9]{0,12}$/);

const upsertPricingOverrideSchema = z
  .object({
    billing_account_id: z.uuid(),
    model_name: z.union([z.literal("*"), z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,149}$/)]),
    operation: z.union([z.literal("*"), operationEnum]).default("*"),
    override_kind: z.enum(["EXACT_PRICE", "MULTIPLIER"]),
    billing_price_id: z.uuid().nullable().optional(),
    billing_template_id: z.uuid().nullable().optional(),
    multiplier_numerator: multiplierIntSchema.nullable().optional(),
    multiplier_denominator: multiplierIntSchema.nullable().optional(),
    enabled: z.boolean().default(true),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.override_kind === "EXACT_PRICE") {
      if (v.model_name === "*") {
        ctx.addIssue({
          code: "custom",
          path: ["model_name"],
          message: "EXACT_PRICE override requires a concrete model_name",
        });
      }
      if (!v.billing_price_id && !v.billing_template_id) {
        ctx.addIssue({
          code: "custom",
          path: ["billing_price_id"],
          message: "billing_price_id or billing_template_id is required for EXACT_PRICE",
        });
      }
    } else if (!v.multiplier_numerator || !v.multiplier_denominator) {
      ctx.addIssue({
        code: "custom",
        path: ["multiplier_numerator"],
        message: "multiplier_numerator and multiplier_denominator are required for MULTIPLIER",
      });
    }
  });

export function createAdminCatalogRoutes(deps: ConsoleDeps) {
  const app = new Hono<ConsoleEnv>();

  async function resolveTemplatePriceId(templateId: string, expectedSide: "CUSTOMER" | "SUPPLIER") {
    const [tpl] = await deps.orm
      .select()
      .from(pricingTemplates)
      .where(eq(pricingTemplates.id, templateId))
      .limit(1);
    if (!tpl || tpl.side !== expectedSide) {
      throw new GatewayError(
        400,
        "invalid_template",
        `Pricing template not found for ${expectedSide}`,
      );
    }
    const synced = await deps.sync.catalog.syncPricingTemplate(tpl.id);
    if (!synced.currentPriceVersionId) {
      throw new GatewayError(500, "template_sync_error", "Template price version missing");
    }
    return synced;
  }

  async function prepareRoutePriceTemplates(body: {
    billing_price_id?: string | undefined;
    cost_version_id?: string | undefined;
    billing_template_id?: string | undefined;
    cost_template_id?: string | undefined;
  }) {
    const customer =
      !body.billing_price_id && body.billing_template_id
        ? await resolveTemplatePriceId(body.billing_template_id, "CUSTOMER")
        : undefined;
    const supplier =
      !body.cost_version_id && body.cost_template_id
        ? await resolveTemplatePriceId(body.cost_template_id, "SUPPLIER")
        : undefined;
    return { customer: customer?.id, supplier: supplier?.id };
  }

  async function ensureCustomerPriceSnapshot(
    priceId: string,
    errorCode = "invalid_price_override",
  ): Promise<void> {
    const [local] = await deps.orm
      .select({ id: priceVersionSnapshots.id, side: priceVersionSnapshots.side })
      .from(priceVersionSnapshots)
      .where(eq(priceVersionSnapshots.id, priceId))
      .limit(1);
    if (local) {
      if (local.side !== "CUSTOMER") {
        throw new GatewayError(400, errorCode, "A customer price version is required");
      }
      return;
    }
    const remote = await deps.gateway.getPriceVersion(priceId);
    if (remote.side !== "CUSTOMER") {
      throw new GatewayError(400, errorCode, "A customer price version is required");
    }
    await deps.orm
      .insert(priceVersionSnapshots)
      .values({
        id: remote.id,
        templateId: null,
        side: remote.side,
        currency: remote.currency,
        basis: remote.basis,
        rates: remote.rates,
        ceilings: remote.ceilings,
        pricingSpec: remote.pricing_spec ?? null,
      })
      .onConflictDoNothing({ target: priceVersionSnapshots.id });
  }

  registerAdminUpstreamRoutes({ app, deps });

  app.get("/pricing-templates", async (c) => {
    const { limit, offset } = parseLimitOffset(c, 100, 200);
    const search = c.req.query("search")?.trim();
    const side = c.req.query("side")?.trim();
    const currency = c.req.query("currency")?.trim().toUpperCase();
    const conds: DrizzleSQL[] = [];
    if (search) conds.push(ilike(pricingTemplates.name, `%${search}%`));
    if (side === "CUSTOMER" || side === "SUPPLIER") conds.push(eq(pricingTemplates.side, side));
    if (currency) conds.push(eq(pricingTemplates.currency, currency));
    const where = conds.length > 0 ? and(...conds) : undefined;
    const [items, countRows] = await Promise.all([
      deps.orm
        .select({
          ...getTableColumns(pricingTemplates),
          boundRouteCount: sql<number>`(
            SELECT count(DISTINCT r.id)::int
            FROM public.routes r
            WHERE (
              "pricing_templates"."side" = 'CUSTOMER' AND (
                r.billing_price_id = "pricing_templates"."current_price_version_id"
                OR EXISTS (
                  SELECT 1 FROM public.price_version_snapshots pvs
                  WHERE pvs.id = r.billing_price_id AND pvs.template_id = "pricing_templates"."id"
                )
              )
            ) OR (
              "pricing_templates"."side" = 'SUPPLIER' AND (
                r.cost_version_id = "pricing_templates"."current_price_version_id"
                OR EXISTS (
                  SELECT 1 FROM public.price_version_snapshots pvs
                  WHERE pvs.id = r.cost_version_id AND pvs.template_id = "pricing_templates"."id"
                )
              )
            )
          )`,
        })
        .from(pricingTemplates)
        .where(where)
        .orderBy(desc(pricingTemplates.createdAt), pricingTemplates.id)
        .limit(limit)
        .offset(offset),
      deps.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(pricingTemplates)
        .where(where),
    ]);
    return c.json({ items, total: Number(countRows[0]?.total ?? 0), limit, offset });
  });

  app.post("/pricing-templates", async (c) => {
    const actor = c.get("user");
    const body = await parseJsonBody(c, createPricingTemplateSchema);
    const id = crypto.randomUUID();
    await deps.orm.insert(pricingTemplates).values({
      id,
      name: body.name,
      side: body.side,
      currency: body.currency,
      basis: body.basis,
      rates: body.rates as Pricing["rates"],
      ceilings: body.ceilings,
      pricingSpec: (body.pricing_spec as PricingSpec | null | undefined) ?? null,
      syncStatus: "PENDING",
    });
    try {
      const synced = await deps.sync.catalog.syncPricingTemplate(id);
      await recordAuditLog(deps.orm, {
        actor,
        action: "admin.pricing_template.create",
        targetType: "pricing_template",
        targetId: id,
        metadata: { price_version_id: synced.currentPriceVersionId },
      });
      return c.json(synced, 201);
    } catch (err) {
      if (err instanceof GatewayError && err.status >= 400 && err.status < 500) {
        await deps.orm.delete(pricingTemplates).where(eq(pricingTemplates.id, id));
      }
      throw err;
    }
  });

  app.patch("/pricing-templates/:id", async (c) => {
    const actor = c.get("user");
    const id = parseUuid(c.req.param("id"), "id");
    const body = await parseJsonBody(c, updatePricingTemplateSchema);
    const [existing] = await deps.orm
      .select()
      .from(pricingTemplates)
      .where(eq(pricingTemplates.id, id))
      .limit(1);
    if (!existing) throw new GatewayError(404, "not_found", "Pricing template not found");

    const pricingChanged =
      body.basis !== undefined ||
      body.rates !== undefined ||
      body.ceilings !== undefined ||
      body.pricing_spec !== undefined;
    const [updated] = await deps.orm
      .update(pricingTemplates)
      .set({
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.basis !== undefined ? { basis: body.basis } : {}),
        ...(body.rates !== undefined ? { rates: body.rates as Pricing["rates"] } : {}),
        ...(body.ceilings !== undefined ? { ceilings: body.ceilings } : {}),
        ...(body.pricing_spec !== undefined
          ? { pricingSpec: body.pricing_spec as PricingSpec | null }
          : {}),
        ...(pricingChanged
          ? {
              pendingPriceVersionId: null,
              pendingPriceRevision: null,
              desiredRevision: sql`${pricingTemplates.desiredRevision} + 1`,
              syncStatus: "PENDING",
            }
          : {}),
        updatedAt: sql`now()`,
      })
      .where(eq(pricingTemplates.id, id))
      .returning();

    const synced = pricingChanged ? await deps.sync.catalog.syncPricingTemplate(id) : updated!;
    await recordAuditLog(deps.orm, {
      actor,
      action: "admin.pricing_template.update",
      targetType: "pricing_template",
      targetId: id,
      metadata: { new_price_version_id: synced.currentPriceVersionId },
    });
    return c.json(synced);
  });

  app.get("/pricing-templates/versions/:id", async (c) => {
    const id = parseUuid(c.req.param("id"), "id");
    const [price, [template]] = await Promise.all([
      deps.gateway.getPriceVersion(id),
      deps.orm
        .select({ name: pricingTemplates.name })
        .from(priceVersionSnapshots)
        .innerJoin(pricingTemplates, eq(pricingTemplates.id, priceVersionSnapshots.templateId))
        .where(eq(priceVersionSnapshots.id, id)),
    ]);
    return c.json({ ...price, templateName: template?.name ?? null });
  });

  app.get("/models", async (c) => {
    const { limit, offset } = parseLimitOffset(c, 100, 200);
    const search = c.req.query("search")?.trim();
    const brand = c.req.query("brand")?.trim();
    const isPublic = c.req.query("is_public")?.trim();
    const enabled = c.req.query("enabled")?.trim();
    const conds: DrizzleSQL[] = [];
    if (search) {
      conds.push(
        or(
          ilike(modelCatalog.name, `%${search}%`),
          ilike(modelCatalog.displayName, `%${search}%`),
          ilike(modelCatalog.providerBrand, `%${search}%`),
        )!,
      );
    }
    if (brand) conds.push(eq(modelCatalog.providerBrand, brand));
    if (isPublic === "true" || isPublic === "false") {
      conds.push(eq(modelCatalog.isPublic, isPublic === "true"));
    }
    if (enabled === "true" || enabled === "false") {
      conds.push(eq(modelCatalog.enabled, enabled === "true"));
    }
    const {
      creationId: _creationId,
      pendingConfiguration: _pendingConfiguration,
      ...modelColumns
    } = getTableColumns(modelCatalog);
    const where = conds.length > 0 ? and(...conds) : undefined;
    const [items, countRows] = await Promise.all([
      deps.orm
        .select({
          model: modelColumns,
          enabledRouteCount: configuredRouteCount(),
          marketPrice: {
            id: priceVersionSnapshots.id,
            rates: priceVersionSnapshots.rates,
            currency: priceVersionSnapshots.currency,
          },
          marketPriceTemplateName: pricingTemplates.name,
        })
        .from(modelCatalog)
        .leftJoin(
          priceVersionSnapshots,
          eq(priceVersionSnapshots.id, modelCatalog.marketPriceVersionId),
        )
        .leftJoin(pricingTemplates, eq(pricingTemplates.id, priceVersionSnapshots.templateId))
        .where(where)
        .orderBy(desc(modelCatalog.createdAt), modelCatalog.name)
        .limit(limit)
        .offset(offset),
      deps.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(modelCatalog)
        .where(where),
    ]);
    return c.json({
      items: items.map(({ model, ...row }) => ({ ...model, ...row })),
      total: Number(countRows[0]?.total ?? 0),
      limit,
      offset,
      catalogStale: c.get("catalogStale"),
    });
  });

  async function saveModel(
    c: Context<ConsoleEnv>,
    write: Parameters<typeof deps.sync.catalog.saveModel>[0],
    body: z.infer<typeof updateModelSchema>,
  ) {
    const actor = c.get("user");
    if (body.market_price_version_id)
      await ensureCustomerPriceSnapshot(body.market_price_version_id, "invalid_market_price");
    const {
      creationId: _creationId,
      pendingConfiguration: _pendingConfiguration,
      ...model
    } = await deps.sync.catalog.saveModel(write, {
      ...(body.display_name !== undefined ? { displayName: body.display_name } : {}),
      ...(body.provider_brand !== undefined ? { providerBrand: body.provider_brand } : {}),
      ...(body.description !== undefined ? { description: body.description } : {}),
      ...(body.context_length !== undefined ? { contextLength: body.context_length } : {}),
      ...(body.max_output_tokens !== undefined ? { maxOutputTokens: body.max_output_tokens } : {}),
      ...(body.operations !== undefined ? { operations: body.operations } : {}),
      ...(body.routing_strategy !== undefined ? { routingStrategy: body.routing_strategy } : {}),
      ...(body.adaptive_routing !== undefined ? { adaptiveRouting: body.adaptive_routing } : {}),
      ...(body.tags !== undefined ? { tags: body.tags } : {}),
      ...(body.market_price_version_id !== undefined
        ? { marketPriceVersionId: body.market_price_version_id }
        : {}),
      ...(body.is_public !== undefined ? { isPublic: body.is_public } : {}),
      ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
    });
    let finalModel = model;
    if (body.catalog_metadata !== undefined) {
      const [updatedMeta] = await deps.orm
        .update(modelCatalog)
        .set({ catalogMetadata: body.catalog_metadata, updatedAt: sql`now()` })
        .where(eq(modelCatalog.name, write.name))
        .returning();
      if (updatedMeta) {
        const { creationId: _cid, pendingConfiguration: _pc, ...cleanMeta } = updatedMeta;
        finalModel = cleanMeta;
      }
    }
    await recordAuditLog(deps.orm, {
      actor,
      action: write.kind === "create" ? "admin.model.create" : "admin.model.update",
      targetType: "model",
      targetId: write.name,
    });
    return c.json(finalModel, write.kind === "create" ? 201 : 200);
  }

  app.post("/models", async (c) => {
    const { name, display_name, operations, ...body } = await parseJsonBody(c, createModelSchema);
    return saveModel(c, { kind: "create", name, displayName: display_name, operations }, body);
  });

  app.patch("/models/:name", async (c) => {
    const name = modelNameSchema.safeParse(c.req.param("name"));
    if (!name.success) throw new GatewayError(400, "validation_error", "Invalid model name");
    return saveModel(
      c,
      { kind: "update", name: name.data },
      await parseJsonBody(c, updateModelSchema),
    );
  });

  app.get("/routes", async (c) => {
    const { limit, offset } = parseLimitOffset(c, 100, 200);
    const search = c.req.query("search")?.trim();
    const modelName = c.req.query("model_name")?.trim();
    const channelId = c.req.query("channel_id")?.trim();
    const enabled = c.req.query("enabled")?.trim();
    const conds: DrizzleSQL[] = [];
    if (search) {
      conds.push(
        or(ilike(routes.modelName, `%${search}%`), ilike(routes.upstreamModel, `%${search}%`))!,
      );
    }
    if (modelName) conds.push(eq(routes.modelName, modelName));
    if (channelId) conds.push(eq(routes.channelId, parseUuid(channelId, "channel_id")));
    if (enabled === "true" || enabled === "false") {
      conds.push(eq(routes.enabled, enabled === "true"));
    }
    const where = conds.length > 0 ? and(...conds) : undefined;
    const [items, countRows] = await Promise.all([
      deps.orm
        .select({
          ...getTableColumns(routes),
          effectiveOperations: sql<string[]>`COALESCE(${routes.operationAllowlist},
            (SELECT m.operations FROM public.model_catalog m WHERE m.name = ${routes.modelName}))`,
          channelName: sql<
            string | null
          >`(SELECT ch.name FROM public.channels ch WHERE ch.id = "routes"."channel_id")`,
          billingTemplateName: sql<string | null>`(
            SELECT pt.name
            FROM public.price_version_snapshots pvs
            JOIN public.pricing_templates pt ON pt.id = pvs.template_id
            WHERE pvs.id = "routes"."billing_price_id"
            LIMIT 1
          )`,
          costTemplateName: sql<string | null>`(
            SELECT pt.name
            FROM public.price_version_snapshots pvs
            JOIN public.pricing_templates pt ON pt.id = pvs.template_id
            WHERE pvs.id = "routes"."cost_version_id"
            LIMIT 1
          )`,
          billingCurrency: sql<
            string | null
          >`(SELECT pvs.currency FROM public.price_version_snapshots pvs WHERE pvs.id = "routes"."billing_price_id" LIMIT 1)`,
          billingRates: sql<
            Pricing["rates"] | null
          >`(SELECT pvs.rates FROM public.price_version_snapshots pvs WHERE pvs.id = "routes"."billing_price_id" LIMIT 1)`,
          costCurrency: sql<
            string | null
          >`(SELECT pvs.currency FROM public.price_version_snapshots pvs WHERE pvs.id = "routes"."cost_version_id" LIMIT 1)`,
          costRates: sql<
            Pricing["rates"] | null
          >`(SELECT pvs.rates FROM public.price_version_snapshots pvs WHERE pvs.id = "routes"."cost_version_id" LIMIT 1)`,
        })
        .from(routes)
        .where(where)
        .orderBy(desc(routes.createdAt), routes.id)
        .limit(limit)
        .offset(offset),
      deps.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(routes)
        .where(where),
    ]);
    return c.json({
      items,
      total: Number(countRows[0]?.total ?? 0),
      limit,
      offset,
      catalogStale: c.get("catalogStale"),
    });
  });

  app.post("/routes", async (c) => {
    const actor = c.get("user");
    const body = await parseJsonBody(c, createRouteSchema);
    const templates = await prepareRoutePriceTemplates(body);
    const id = crypto.randomUUID();
    await deps.orm.transaction(async (tx) => {
      const prices = await readLockedRouteTemplatePrices(tx, templates);
      const billingPriceId = body.billing_price_id ?? prices.billingPriceId;
      const costVersionId = body.cost_version_id ?? prices.costVersionId;
      if (!billingPriceId || !costVersionId) {
        throw new GatewayError(
          400,
          "validation_error",
          "billing_price_id/billing_template_id and cost_version_id/cost_template_id are required",
        );
      }
      const [model] = await tx
        .select()
        .from(modelCatalog)
        .where(eq(modelCatalog.name, body.model_name))
        .for("update");
      if (!model) throw new GatewayError(404, "not_found", "Model not found");
      if (
        model.pendingReleaseId ||
        (model.syncStatus !== "SYNCED" && model.desiredRevision > model.syncedRevision)
      ) {
        throw new GatewayError(409, "model_onboarding_conflict", "Model is awaiting confirmation");
      }
      if (body.operation_allowlist?.some((operation) => !model.operations.includes(operation))) {
        throw new GatewayError(
          400,
          "invalid_route_operations",
          "Route operations must belong to the model",
        );
      }
      await tx.insert(routes).values({
        id,
        modelName: body.model_name,
        channelId: body.channel_id,
        upstreamModel: body.upstream_model,
        operationAllowlist: body.operation_allowlist,
        priority: body.priority,
        weight: body.weight,
        billingPriceId,
        costVersionId,
        requestPolicy: body.request_policy,
        adapterOverrides: body.adapter_overrides,
        retryPolicy: body.retry_policy,
        enabled: body.enabled,
        syncStatus: "PENDING",
      });
    });
    try {
      const synced = await deps.sync.catalog.syncRoute(id, false);
      await recordAuditLog(deps.orm, {
        actor,
        action: "admin.route.create",
        targetType: "route",
        targetId: id,
      });
      return c.json(synced, 201);
    } catch (err) {
      if (err instanceof GatewayError && err.status >= 400 && err.status < 500) {
        await deps.orm.delete(routes).where(eq(routes.id, id));
      }
      throw err;
    }
  });

  app.patch("/routes/:id", async (c) => {
    const actor = c.get("user");
    const id = parseUuid(c.req.param("id"), "id");
    const body = await parseJsonBody(c, updateRouteSchema);
    const [known] = await deps.orm.select({ id: routes.id }).from(routes).where(eq(routes.id, id));
    if (!known || body.expected_revision !== undefined) await deps.sync.refreshInventory();
    const templates = await prepareRoutePriceTemplates(body);
    const synced = await deps.sync.catalog.updateRoute(
      id,
      {
        ...(body.channel_id !== undefined ? { channelId: body.channel_id } : {}),
        ...(body.upstream_model !== undefined ? { upstreamModel: body.upstream_model } : {}),
        ...(body.operation_allowlist !== undefined
          ? { operationAllowlist: body.operation_allowlist }
          : {}),
        ...(body.priority !== undefined ? { priority: body.priority } : {}),
        ...(body.weight !== undefined ? { weight: body.weight } : {}),
        ...(body.billing_price_id !== undefined ? { billingPriceId: body.billing_price_id } : {}),
        ...(body.cost_version_id !== undefined ? { costVersionId: body.cost_version_id } : {}),
        ...(body.request_policy !== undefined ? { requestPolicy: body.request_policy } : {}),
        ...(body.adapter_overrides !== undefined
          ? { adapterOverrides: body.adapter_overrides }
          : {}),
        ...(body.retry_policy !== undefined ? { retryPolicy: body.retry_policy } : {}),
        ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
      },
      templates,
      body.expected_revision,
    );
    await recordAuditLog(deps.orm, {
      actor,
      action: "admin.route.update",
      targetType: "route",
      targetId: id,
    });
    return c.json(synced);
  });

  app.get("/pricing-overrides", async (c) => {
    const billingAccountId = parseBillingAccountFilter(c, "limit", "offset");
    const { limit, offset } = parseLimitOffset(c, 100, 200);
    const items = billingAccountId
      ? await deps.orm
          .select()
          .from(pricingOverrides)
          .where(
            eq(
              pricingOverrides.billingAccountId,
              parseUuid(billingAccountId, "billing_account_id"),
            ),
          )
          .orderBy(desc(pricingOverrides.createdAt))
          .limit(limit)
          .offset(offset)
      : await deps.orm
          .select()
          .from(pricingOverrides)
          .orderBy(desc(pricingOverrides.createdAt))
          .limit(limit)
          .offset(offset);
    return c.json({ items, limit, offset });
  });

  app.put("/pricing-overrides", async (c) => {
    const actor = c.get("user");
    const body = await parseJsonBody(c, upsertPricingOverrideSchema);
    let billingPriceId = body.billing_price_id ?? null;
    if (body.override_kind === "EXACT_PRICE") {
      if (!billingPriceId && body.billing_template_id) {
        const tpl = await resolveTemplatePriceId(body.billing_template_id, "CUSTOMER");
        billingPriceId = tpl.currentPriceVersionId;
      }
      if (!billingPriceId) {
        throw new GatewayError(400, "validation_error", "billing_price_id is required");
      }
      await ensureCustomerPriceSnapshot(billingPriceId);
    }

    const synced = await deps.sync.catalog.upsertPricingOverride({
      billingAccountId: body.billing_account_id,
      modelName: body.model_name,
      operation: body.operation,
      overrideKind: body.override_kind,
      billingPriceId: body.override_kind === "EXACT_PRICE" ? billingPriceId : null,
      multiplierNumerator:
        body.override_kind === "MULTIPLIER" ? (body.multiplier_numerator ?? null) : null,
      multiplierDenominator:
        body.override_kind === "MULTIPLIER" ? (body.multiplier_denominator ?? null) : null,
      enabled: body.enabled,
    });
    await recordAuditLog(deps.orm, {
      actor,
      action: "admin.pricing_override.upsert",
      targetType: "pricing_override",
      targetId: synced.id,
      metadata: {
        billing_account_id: body.billing_account_id,
        model_name: body.model_name,
        override_kind: body.override_kind,
      },
    });
    return c.json(synced);
  });

  app.post("/sync/reconcile", async (c) => {
    const actor = c.get("user");
    const result = await deps.sync.reconcilePending();
    await recordAuditLog(deps.orm, {
      actor,
      action: "admin.sync.reconcile",
      targetType: "system",
      targetId: "reconciler",
      metadata: result,
    });
    return c.json(result);
  });

  return app;
}
