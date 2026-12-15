import { Hono } from "hono";
import { z } from "zod";
import { GatewayError } from "@gateway/contracts";
import { recordAuditLog, requireOrgMember } from "../auth.ts";
import {
  parseJsonBody,
  parseLimitOffset,
  parseUuid,
  requireClientAuth,
  type ConsoleDeps,
  type ConsoleEnv,
} from "./shared.ts";

const createInvoiceSchema = z.strictObject({
  billing_account_id: z.uuid(),
  point_order_id: z.uuid().nullable().optional(),
  legal_name: z.string().trim().min(1).max(200),
  tax_id: z.string().trim().max(100).default(""),
  billing_email: z.string().trim().max(200).default(""),
  address_line1: z.string().trim().max(300).default(""),
  city: z.string().trim().max(120).default(""),
  country: z.string().trim().max(120).default(""),
  amount_minor: z.number().int().min(1).max(1_000_000_000),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .default("USD"),
  idempotency_key: z.string().trim().min(1).max(128),
});

const adminInvoiceDecisionSchema = z.strictObject({
  status: z.enum(["ISSUED", "REJECTED"]),
  invoice_number: z.string().trim().min(1).max(120).optional(),
  pdf_url: z.url().max(1024).nullable().optional(),
  rejection_reason: z.string().trim().min(1).max(500).optional(),
});

type InvoiceRow = {
  id: string;
  org_id: string;
  billing_account_id: string;
  user_id: string;
  point_order_id: string | null;
  legal_name: string;
  tax_id: string;
  billing_email: string;
  address_json: Record<string, unknown>;
  amount_minor: string;
  currency: string;
  status: "PENDING" | "ISSUED" | "REJECTED";
  invoice_number: string | null;
  pdf_url: string | null;
  rejection_reason: string | null;
  decided_by: string | null;
  decided_at: Date | null;
  created_at: Date;
  updated_at: Date;
};

export function createClientInvoiceRoutes(deps: ConsoleDeps) {
  const app = new Hono<ConsoleEnv>();
  const auth = requireClientAuth(deps);

  app.get("/orgs/:orgId/invoices", auth, async (c) => {
    const user = c.get("user");
    const orgId = parseUuid(c.req.param("orgId"), "orgId");
    await requireOrgMember(deps.orm, user.id, orgId, ["OWNER", "ADMIN", "FINANCE"]);
    const { limit, offset } = parseLimitOffset(c, 50, 200);
    const [items, countRows] = await Promise.all([
      deps.db<InvoiceRow[]>`
        SELECT id, org_id, billing_account_id, user_id, point_order_id, legal_name, tax_id,
               billing_email, address_json, amount_minor::text, currency, status, invoice_number,
               pdf_url, rejection_reason, decided_by, decided_at, created_at, updated_at
        FROM public.invoice_requests
        WHERE org_id = ${orgId}
        ORDER BY created_at DESC, id DESC
        LIMIT ${limit} OFFSET ${offset}
      `,
      deps.db<Array<{ total: number }>>`
        SELECT count(*)::int AS total FROM public.invoice_requests WHERE org_id = ${orgId}
      `,
    ]);
    return c.json({ items, total: countRows[0]?.total ?? 0, limit, offset });
  });

  app.post("/orgs/:orgId/invoices", auth, async (c) => {
    const user = c.get("user");
    const orgId = parseUuid(c.req.param("orgId"), "orgId");
    await requireOrgMember(deps.orm, user.id, orgId, ["OWNER", "ADMIN", "FINANCE"]);
    const body = await parseJsonBody(c, createInvoiceSchema);
    const [existing] = await deps.db<InvoiceRow[]>`
      SELECT id, org_id, billing_account_id, user_id, point_order_id, legal_name, tax_id,
             billing_email, address_json, amount_minor::text, currency, status, invoice_number,
             pdf_url, rejection_reason, decided_by, decided_at, created_at, updated_at
      FROM public.invoice_requests
      WHERE org_id = ${orgId} AND idempotency_key = ${body.idempotency_key}
      LIMIT 1
    `;
    if (existing) {
      return c.json(existing, 200);
    }
    const [ba] = await deps.db<Array<{ id: string }>>`
      SELECT id FROM public.billing_accounts
      WHERE id = ${body.billing_account_id} AND org_id = ${orgId}
      LIMIT 1
    `;
    if (!ba) {
      throw new GatewayError(404, "not_found", "Billing account does not belong to organization");
    }
    const id = crypto.randomUUID();
    const addressJson = {
      address_line1: body.address_line1,
      city: body.city,
      country: body.country,
    };
    const [created] = await deps.db<InvoiceRow[]>`
      INSERT INTO public.invoice_requests (
        id, org_id, billing_account_id, user_id, point_order_id, legal_name, tax_id,
        billing_email, address_json, amount_minor, currency, status, idempotency_key
      )
      VALUES (
        ${id}, ${orgId}, ${body.billing_account_id}, ${user.id}, ${body.point_order_id ?? null},
        ${body.legal_name}, ${body.tax_id}, ${body.billing_email || user.email},
        ${JSON.stringify(addressJson)}::text::jsonb, ${body.amount_minor}, ${body.currency},
        'PENDING', ${body.idempotency_key}
      )
      RETURNING id, org_id, billing_account_id, user_id, point_order_id, legal_name, tax_id,
                billing_email, address_json, amount_minor::text, currency, status, invoice_number,
                pdf_url, rejection_reason, decided_by, decided_at, created_at, updated_at
    `;
    await recordAuditLog(deps.orm, {
      actor: user,
      orgId,
      action: "invoice.request",
      targetType: "invoice_request",
      targetId: id,
    });
    return c.json(created, 201);
  });

  return app;
}

export function createAdminInvoiceRoutes(deps: ConsoleDeps) {
  const app = new Hono<ConsoleEnv>();

  app.get("/invoices", async (c) => {
    const { limit, offset } = parseLimitOffset(c, 50, 200);
    const status = c.req.query("status")?.trim() || null;
    const [items, countRows] = await Promise.all([
      deps.db<Array<InvoiceRow & { org_name: string; requester_email: string }>>`
        SELECT i.id, i.org_id, i.billing_account_id, i.user_id, i.point_order_id, i.legal_name,
               i.tax_id, i.billing_email, i.address_json, i.amount_minor::text, i.currency,
               i.status, i.invoice_number, i.pdf_url, i.rejection_reason, i.decided_by,
               i.decided_at, i.created_at, i.updated_at, o.name AS org_name, u.email AS requester_email
        FROM public.invoice_requests i
        JOIN public.organizations o ON o.id = i.org_id
        JOIN public.users u ON u.id = i.user_id
        WHERE (${status}::text IS NULL OR i.status = ${status}::text)
        ORDER BY i.created_at DESC, i.id DESC
        LIMIT ${limit} OFFSET ${offset}
      `,
      deps.db<Array<{ total: number }>>`
        SELECT count(*)::int AS total FROM public.invoice_requests
        WHERE (${status}::text IS NULL OR status = ${status}::text)
      `,
    ]);
    return c.json({ items, total: countRows[0]?.total ?? 0, limit, offset });
  });

  app.patch("/invoices/:id", async (c) => {
    const id = parseUuid(c.req.param("id"), "id");
    const actor = c.get("user");
    const body = await parseJsonBody(c, adminInvoiceDecisionSchema);
    if (body.status === "ISSUED" && !body.invoice_number) {
      throw new GatewayError(400, "validation_error", "invoice_number is required when issuing");
    }
    if (body.status === "REJECTED" && !body.rejection_reason) {
      throw new GatewayError(
        400,
        "validation_error",
        "rejection_reason is required when rejecting",
      );
    }
    const [updated] = await deps.db<InvoiceRow[]>`
      UPDATE public.invoice_requests
      SET status = ${body.status},
          invoice_number = ${body.invoice_number ?? null},
          pdf_url = ${body.pdf_url ?? null},
          rejection_reason = ${body.rejection_reason ?? null},
          decided_by = ${actor.id},
          decided_at = clock_timestamp(),
          updated_at = clock_timestamp()
      WHERE id = ${id}
      RETURNING id, org_id, billing_account_id, user_id, point_order_id, legal_name, tax_id,
                billing_email, address_json, amount_minor::text, currency, status, invoice_number,
                pdf_url, rejection_reason, decided_by, decided_at, created_at, updated_at
    `;
    if (!updated) throw new GatewayError(404, "not_found", "Invoice request not found");
    await recordAuditLog(deps.orm, {
      actor,
      orgId: updated.org_id,
      action: `invoice.${body.status.toLowerCase()}`,
      targetType: "invoice_request",
      targetId: id,
    });
    return c.json(updated);
  });

  return app;
}
