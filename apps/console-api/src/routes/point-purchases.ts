import { fiatCurrencySchema, GatewayError } from "@gateway/contracts";
import { SERVICE_POINTS } from "@gateway/kernel";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { z } from "zod";
import {
  recordAuditLog,
  constantTimeEquals,
  extractBearerToken,
  requireBillingAccountAccess,
  type AuthUser,
} from "../auth.ts";
import { createPointAnchor, listPointAnchors } from "../point-anchors.ts";
import { MAX_PAYMENT_MINOR, selectActiveAnchor } from "../point-billing-policy.ts";
import {
  CHANNEL_REFERENCE_PATTERN,
  listPointStatement,
  listReadyPointRefunds,
  PAYMENT_CHANNEL_PATTERN,
  STATEMENT_MAX_RANGE_MS,
} from "../point-payment-channels.ts";
import {
  confirmPointPayment,
  createPointOrder,
  describePointOrder,
  describePointOrders,
  listPointPaymentExceptions,
  orderWithRefundsColumns,
  recordPointSettlement,
  retryPointCredit,
  type PointOrderWithRefunds,
} from "../point-purchases.ts";
import { listPointPackages, savePointPackage } from "../point-packages.ts";
import { beginPointRefund, listPointRefunds, resolvePointRefund } from "../point-refunds.ts";
import { prepareUncreditedRefund, recordUncreditedRefund } from "../point-uncredited-refunds.ts";
import { listPointOrderQueue, salesMetrics, summarizePointSales } from "../point-reports.ts";
import {
  nonNegativeAtomsSchema,
  parseJsonBody,
  parseLimitOffset,
  parseUuid,
  positiveAtomsSchema,
  requireClientAuth,
  type ConsoleDeps,
  type ConsoleEnv,
} from "./shared.ts";

const minor = z
  .string()
  .regex(/^[1-9][0-9]{0,12}$/)
  .refine((v) => BigInt(v) <= MAX_PAYMENT_MINOR);
const paymentCurrency = fiatCurrencySchema;
const uuid = z.uuid().transform((value) => value.toLowerCase());
const timestamp = z.iso
  .datetime({ offset: true })
  .transform((value) => new Date(value).toISOString());
const reference = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .refine((value) => !value.includes("\0"));
const channelReference = reference.regex(CHANNEL_REFERENCE_PATTERN);
const channel = z.string().regex(PAYMENT_CHANNEL_PATTERN);
const page = { limit: z.string().optional(), offset: z.string().optional() };
const readyRefundsSchema = z.strictObject({ channel: channel.optional(), ...page });
const statementSchema = z
  .strictObject({
    channel: channel.optional(),
    from: timestamp,
    to: timestamp,
    ...page,
  })
  .refine(({ from, to }) => {
    const span = Date.parse(to) - Date.parse(from);
    return span > 0 && span <= STATEMENT_MAX_RANGE_MS;
  });
const packageFields = {
  id: uuid,
  name: z.string().trim().min(1).max(120),
  payment_currency: paymentCurrency,
  enabled: z.boolean(),
};
const packageSchema = z.discriminatedUnion("amount_mode", [
  z
    .strictObject({
      ...packageFields,
      amount_mode: z.literal("FIXED"),
      payment_minor: minor,
      bonus_points_atoms: nonNegativeAtomsSchema,
      bonus_valid_days: z.number().int().min(1).max(3650).nullable(),
    })
    .refine((pkg) => pkg.bonus_valid_days === null || pkg.bonus_points_atoms !== "0", {
      message: "bonus_valid_days requires bonus points",
    }),
  z
    .strictObject({
      ...packageFields,
      amount_mode: z.literal("CUSTOM"),
      min_payment_minor: minor,
      max_payment_minor: minor,
    })
    .refine((pkg) => BigInt(pkg.min_payment_minor) <= BigInt(pkg.max_payment_minor), {
      message: "min_payment_minor must not exceed max_payment_minor",
    }),
]);
const anchorSchema = z.strictObject({
  id: uuid,
  base_currency: paymentCurrency,
  points_numerator: positiveAtomsSchema,
  points_denominator: positiveAtomsSchema,
  effective_from: timestamp.optional(),
});
const orderSchema = z.strictObject({
  id: uuid,
  package_id: uuid,
  payment_minor: minor.optional(),
});
const refundSchema = z.strictObject({ id: uuid, refund_minor: minor });
const refundOutcomeSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("CANCEL"), provider_ref: channelReference }),
  z.strictObject({
    action: z.literal("REFUND"),
    provider_ref: channelReference,
    refund_minor: minor,
    payment_currency: paymentCurrency,
    refunded_at: timestamp,
  }),
]);
const uncreditedRefundSchema = z.strictObject({
  payment_ref: channelReference,
  provider_ref: channelReference,
  refund_minor: minor,
  payment_currency: paymentCurrency,
  refunded_at: timestamp,
});
const paymentSchema = z.strictObject({
  payment_ref: channelReference,
  payment_currency: paymentCurrency,
  payment_minor: minor,
  paid_at: z.iso.datetime({ offset: true }),
});
const settlementSchema = z.strictObject({
  reference,
  currency: fiatCurrencySchema,
  net_minor: z.string().regex(/^(0|[1-9][0-9]{0,14})$/),
  fee_minor: z.string().regex(/^(0|[1-9][0-9]{0,14})$/),
  settled_at: timestamp,
});
const queueSchema = z.strictObject({
  state: z
    .enum([
      "PENDING",
      "EXPIRED",
      "PAID",
      "CREDITED",
      "PAYMENT_REVIEW",
      "REFUNDED",
      "ATTENTION",
      "BONUS_FAILURE",
      "PAYMENT_EXCEPTION",
      "REFUND_IN_PROGRESS",
      "HAS_REFUND",
    ])
    .optional(),
  billing_account_id: z.uuid().optional(),
  search: z.string().trim().max(200).optional(),
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
  limit: z.string().optional(),
  offset: z.string().optional(),
});
const summarySchema = z.strictObject({
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
});

const salesBreakdownSchema = summarySchema.extend({
  metric: z.enum(salesMetrics),
  currency: paymentCurrency,
  digits: z.coerce.number().int().min(0).max(18),
  limit: z.string().optional(),
  offset: z.string().optional(),
});

function parseQuery<T>(c: Context<ConsoleEnv>, schema: z.ZodType<T>) {
  const parsed = schema.safeParse(c.req.query());
  if (!parsed.success) throw new GatewayError(400, "validation_error", "Invalid query parameters");
  return parsed.data;
}

async function pointOrderDetails(deps: ConsoleDeps, id: string) {
  const [order, refunds, payment_exceptions] = await Promise.all([
    describePointOrder(deps, id),
    listPointRefunds(deps, id),
    listPointPaymentExceptions(deps, id),
  ]);
  return { ...order, refunds, payment_exceptions };
}

function createPointOrderOperationRoutes(
  deps: ConsoleDeps,
  actorOf: (c: Context<ConsoleEnv>) => AuthUser | undefined,
) {
  const app = new Hono<ConsoleEnv>();
  const orderId = (c: Context<ConsoleEnv>) => parseUuid(c.req.param("orderId"), "orderId");
  app.get("/:orderId", async (c) => c.json(await pointOrderDetails(deps, orderId(c))));
  app.post("/:orderId/payment", async (c) => {
    const id = orderId(c);
    const body = await parseJsonBody(c, paymentSchema);
    await confirmPointPayment(deps, id, body, actorOf(c));
    const order = await describePointOrder(deps, id);
    return c.json(order, order.state === "CREDITED" ? 200 : 202);
  });
  app.put("/:orderId/settlement", async (c) => {
    const id = orderId(c);
    await recordPointSettlement(deps, id, await parseJsonBody(c, settlementSchema), actorOf(c));
    return c.json(await describePointOrder(deps, id));
  });
  app.post("/:orderId/refunds", async (c) => {
    const id = orderId(c);
    const body = await parseJsonBody(c, refundSchema);
    const refund = await beginPointRefund(deps, id, body, actorOf(c));
    return c.json(refund, refund.state === "DEBITING" ? 202 : 200);
  });
  app.put("/:orderId/refunds/:refundId", async (c) => {
    const id = orderId(c);
    const refundId = parseUuid(c.req.param("refundId"), "refundId");
    const body = await parseJsonBody(c, refundOutcomeSchema);
    const refund = await resolvePointRefund(deps, id, refundId, body, actorOf(c));
    return c.json(refund, refund.state === "RESTORING" ? 202 : 200);
  });
  app.post("/:orderId/uncredited-refund", async (c) => {
    const id = orderId(c);
    const { payment_ref } = await parseJsonBody(
      c,
      z.strictObject({ payment_ref: channelReference }),
    );
    return c.json(await prepareUncreditedRefund(deps, id, payment_ref, actorOf(c)));
  });
  app.put("/:orderId/uncredited-refund", async (c) => {
    const id = orderId(c);
    const body = await parseJsonBody(c, uncreditedRefundSchema);
    return c.json(await recordUncreditedRefund(deps, id, body, actorOf(c)));
  });
  return app;
}

export function createClientPointPurchaseRoutes(deps: ConsoleDeps) {
  const app = new Hono<ConsoleEnv>();
  const auth = requireClientAuth(deps);

  app.get("/point-packages", auth, async (c) => {
    c.header("cache-control", "no-store");
    return c.json({ items: await listPointPackages(deps, true) });
  });

  app.get("/billing-accounts/:billingAccountId/point-orders", auth, async (c) => {
    const id = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
    await requireBillingAccountAccess(deps.orm, c.get("user").id, id, ["OWNER", "FINANCE"]);
    const { limit, offset } = parseLimitOffset(c, 30, 100);
    const rows = await deps.db<PointOrderWithRefunds[]>`
      SELECT ${orderWithRefundsColumns(deps.db)} FROM public.point_orders
      WHERE billing_account_id = ${id}
      ORDER BY created_at DESC, id LIMIT ${limit} OFFSET ${offset}
    `;
    const items = await describePointOrders(deps, rows, {
      checkoutBase: deps.config.pointsCheckoutUrl,
    });
    return c.json({ items, limit, offset });
  });

  app.post("/billing-accounts/:billingAccountId/point-orders", auth, async (c) => {
    const id = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
    const { billingAccount } = await requireBillingAccountAccess(deps.orm, c.get("user").id, id, [
      "OWNER",
      "FINANCE",
    ]);
    if (billingAccount.currency !== SERVICE_POINTS || !billingAccount.enabled) {
      throw new GatewayError(409, "billing_unit_conflict", "An active points account is required");
    }
    const body = await parseJsonBody(c, orderSchema);
    const result = await createPointOrder(deps, {
      ...body,
      billingAccountId: id,
    });
    const view = await describePointOrder(deps, result.order.id, {
      checkoutBase: deps.config.pointsCheckoutUrl,
    });
    return c.json(view, result.created ? 201 : 200);
  });

  return app;
}

export function createAdminPointPurchaseRoutes(deps: ConsoleDeps) {
  const app = new Hono<ConsoleEnv>();
  app.get("/finance/point-anchors", async (c) => {
    const items = await listPointAnchors(deps, true);
    const now = Date.now();
    const active = new Set(
      [...new Set(items.map((item) => item.base_currency))].flatMap((currency) => {
        const anchor = selectActiveAnchor(items, currency, now);
        return anchor ? [anchor.id] : [];
      }),
    );
    return c.json({
      items: items.map((item) => ({ ...item, active: active.has(item.id) })),
    });
  });
  app.post("/finance/point-anchors/:id/cancel", async (c) => {
    const id = parseUuid(c.req.param("id"), "id");
    const result = await deps.gateway.ext.cancelFxRate(id, "points", c.get("user").id);
    await recordAuditLog(deps.orm, {
      actor: c.get("user"),
      action: result.replayed ? "points.anchor.cancel.confirmed" : "points.anchor.cancel",
      metadata: { cancelled_by: result.cancelled_by, cancelled_at: result.cancelled_at },
      targetType: "fx_rate",
      targetId: id,
    });
    return c.json(result);
  });
  app.post("/finance/point-anchors", async (c) => {
    const body = await parseJsonBody(c, anchorSchema);
    const { anchor, created } = await createPointAnchor(deps, body, c.get("user"));
    return c.json(anchor, created ? 201 : 200);
  });
  app.get("/finance/point-packages", async (c) =>
    c.json({ items: await listPointPackages(deps, false) }),
  );
  app.put("/finance/point-packages", async (c) => {
    const body = await parseJsonBody(c, packageSchema);
    return c.json(await savePointPackage(deps, body, c.get("user")));
  });
  app.get("/finance/point-orders", async (c) => {
    const query = parseQuery(c, queueSchema);
    const { limit, offset } = parseLimitOffset(c, 50, 200);
    return c.json(
      await listPointOrderQueue(deps, {
        state: query.state,
        billingAccountId: query.billing_account_id,
        search: query.search,
        from: query.from,
        to: query.to,
        limit,
        offset,
      }),
    );
  });
  app.get("/finance/points-summary", async (c) => {
    if (c.req.query("metric") !== undefined) {
      const query = parseQuery(c, salesBreakdownSchema);
      return c.json(
        await summarizePointSales(deps, query, { ...query, ...parseLimitOffset(c, 20, 200) }),
      );
    }
    const query = parseQuery(c, summarySchema);
    return c.json(await summarizePointSales(deps, query));
  });
  app.post("/finance/point-orders/:orderId/credit-retry", async (c) => {
    const id = parseUuid(c.req.param("orderId"), "orderId");
    await retryPointCredit(deps, id, c.get("user"));
    const order = await pointOrderDetails(deps, id);
    return c.json(order, order.state === "CREDITED" ? 200 : 202);
  });
  app.route(
    "/finance/point-orders",
    createPointOrderOperationRoutes(deps, (c) => c.get("user")),
  );
  return app;
}

export function createPointPaymentIntegrationRoutes(deps: ConsoleDeps) {
  const app = new Hono<ConsoleEnv>();
  const paymentService: MiddlewareHandler<ConsoleEnv> = async (c, next) => {
    const token = extractBearerToken(c.req.header("authorization"));
    if (
      !token ||
      !deps.config.pointsPaymentToken ||
      !constantTimeEquals(token, deps.config.pointsPaymentToken)
    ) {
      throw new GatewayError(401, "unauthorized", "Invalid payment service token");
    }
    c.header("cache-control", "no-store");
    await next();
  };
  app.use("/points-orders/*", paymentService);
  app.use("/points-refunds/*", paymentService);
  app.use("/points-statement", paymentService);
  app.get("/points-refunds/ready", async (c) => {
    const query = parseQuery(c, readyRefundsSchema);
    return c.json(
      await listReadyPointRefunds(deps, {
        channel: query.channel,
        ...parseLimitOffset(c, 100, 500),
      }),
    );
  });
  app.get("/points-statement", async (c) => {
    const query = parseQuery(c, statementSchema);
    return c.json(
      await listPointStatement(deps, {
        channel: query.channel,
        from: query.from,
        to: query.to,
        ...parseLimitOffset(c, 100, 500),
      }),
    );
  });
  app.route(
    "/points-orders",
    createPointOrderOperationRoutes(deps, () => undefined),
  );
  return app;
}
