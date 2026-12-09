import type { Hono } from "hono";
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { GatewayError } from "@gateway/contracts";
import {
  canReadEnterpriseFinance,
  isSafePublicWebhookUrl,
  recordAuditLog,
  requireBillingAccountAccess,
} from "../auth.ts";
import { alertDeliveries, alertRules } from "../db/schema.ts";
import {
  nonNegativeAtomsSchema,
  parseJsonBody,
  parseUuid,
  requireClientAuth,
  toBillingAccountScope,
  type ConsoleDeps,
  type ConsoleEnv,
} from "./shared.ts";

const visibleAlertRule = {
  id: alertRules.id,
  billingAccountId: alertRules.billingAccountId,
  kind: alertRules.kind,
  thresholdAtoms: alertRules.thresholdAtoms,
  enabled: alertRules.enabled,
  lastTriggeredAt: alertRules.lastTriggeredAt,
  createdAt: alertRules.createdAt,
  updatedAt: alertRules.updatedAt,
  webhookConfigured: sql<boolean>`${alertRules.webhookUrl} IS NOT NULL`,
};

const visibleAlertDelivery = {
  id: alertDeliveries.id,
  ruleId: alertDeliveries.ruleId,
  billingAccountId: alertDeliveries.billingAccountId,
  status: alertDeliveries.status,
  attempts: alertDeliveries.attempts,
  nextAttemptAt: alertDeliveries.nextAttemptAt,
  lastHttpStatus: alertDeliveries.lastHttpStatus,
  deliveredAt: alertDeliveries.deliveredAt,
  payload: alertDeliveries.payload,
  createdAt: alertDeliveries.createdAt,
  webhookConfigured: sql<boolean>`${alertDeliveries.webhookUrl} IS NOT NULL`,
};

export function registerClientAlertRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps) {
  const auth = requireClientAuth(deps);
  const createAlertSchema = z
    .object({
      kind: z.enum(["LOW_BALANCE", "DAILY_SPEND"]),
      threshold_atoms: nonNegativeAtomsSchema,
      webhook_url: z
        .url()
        .max(1000)
        .refine((v) => deps.config.allowPrivateAlertWebhooks || isSafePublicWebhookUrl(v), {
          message: "webhook_url must be a public HTTPS URL",
        })
        .nullable()
        .optional(),
      enabled: z.boolean().default(true),
    })
    .strict();

  app.get("/billing-accounts/:billingAccountId/alerts", auth, async (c) => {
    const user = c.get("user");
    const billingAccountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
    const { role, enterpriseMemberId } = await requireBillingAccountAccess(
      deps.orm,
      user.id,
      billingAccountId,
    );
    if (enterpriseMemberId && !canReadEnterpriseFinance(role)) {
      throw new GatewayError(403, "forbidden", "Requires enterprise financial permission");
    }
    const [rules, deliveries] = await Promise.all([
      deps.orm
        .select(visibleAlertRule)
        .from(alertRules)
        .where(eq(alertRules.billingAccountId, billingAccountId))
        .orderBy(desc(alertRules.createdAt)),
      deps.orm
        .select(visibleAlertDelivery)
        .from(alertDeliveries)
        .where(eq(alertDeliveries.billingAccountId, billingAccountId))
        .orderBy(desc(alertDeliveries.createdAt))
        .limit(50),
    ]);
    return c.json({
      rules,
      recent_deliveries: deliveries.map((delivery) => ({
        ...delivery,
        payload: toBillingAccountScope(delivery.payload, billingAccountId),
      })),
    });
  });

  app.post("/billing-accounts/:billingAccountId/alerts", auth, async (c) => {
    const user = c.get("user");
    const billingAccountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
    const { billingAccount, role, enterpriseMemberId } = await requireBillingAccountAccess(
      deps.orm,
      user.id,
      billingAccountId,
      ["OWNER", "ADMIN", "FINANCE"],
    );
    if (enterpriseMemberId && !canReadEnterpriseFinance(role)) {
      throw new GatewayError(403, "forbidden", "Requires enterprise financial permission");
    }
    const body = await parseJsonBody(c, createAlertSchema);
    const ruleId = crypto.randomUUID();
    const [created] = await deps.orm
      .insert(alertRules)
      .values({
        id: ruleId,
        billingAccountId,
        kind: body.kind,
        thresholdAtoms: body.threshold_atoms,
        webhookUrl: body.webhook_url ?? null,
        enabled: body.enabled,
      })
      .returning(visibleAlertRule);
    await recordAuditLog(deps.orm, {
      actor: user,
      orgId: billingAccount.orgId,
      action: "alert.create",
      targetType: "alert_rule",
      targetId: ruleId,
    });
    return c.json(created, 201);
  });

  app.delete("/billing-accounts/:billingAccountId/alerts/:ruleId", auth, async (c) => {
    const user = c.get("user");
    const billingAccountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
    const ruleId = parseUuid(c.req.param("ruleId"), "ruleId");
    const { billingAccount, role, enterpriseMemberId } = await requireBillingAccountAccess(
      deps.orm,
      user.id,
      billingAccountId,
      ["OWNER", "ADMIN", "FINANCE"],
    );
    if (enterpriseMemberId && !canReadEnterpriseFinance(role)) {
      throw new GatewayError(403, "forbidden", "Requires enterprise financial permission");
    }
    const deleted = await deps.orm
      .delete(alertRules)
      .where(and(eq(alertRules.id, ruleId), eq(alertRules.billingAccountId, billingAccountId)))
      .returning({ id: alertRules.id });
    if (deleted.length === 0) throw new GatewayError(404, "not_found", "Alert rule not found");
    await recordAuditLog(deps.orm, {
      actor: user,
      orgId: billingAccount.orgId,
      action: "alert.delete",
      targetType: "alert_rule",
      targetId: ruleId,
    });
    return c.json({ ok: true, id: ruleId });
  });
}
