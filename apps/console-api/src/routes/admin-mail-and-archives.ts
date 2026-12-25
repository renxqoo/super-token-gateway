import { GatewayError } from "@gateway/contracts";
import type { MailJobTemplate } from "@gateway/db";
import type { Hono } from "hono";
import { z } from "zod";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import {
  getClientIp,
  parseJsonField,
  parseQuery,
  requireUuid,
  TS_ISO_FMT,
  writeAuditLog,
} from "../http.ts";
import { createSessionMiddleware } from "../security.ts";

const adminInvoicesQuerySchema = z
  .object({
    organization_id: z.uuid().optional(),
    status: z.enum(["ISSUED", "VOID"]).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict();

const adminMailJobsQuerySchema = z
  .object({
    status: z.enum(["PENDING", "SENT", "FAILED"]).optional(),
    template: z
      .enum(["ORG_INVITE", "ALERT", "PASSWORD_RESET", "EMAIL_VERIFY", "ACCOUNT_ACTIVATION"])
      .optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict();

type AdminInvoiceRow = {
  id: string;
  organization_id: string;
  organization_name: string;
  organization_slug: string;
  payment_order_id: string;
  invoice_number: string;
  currency: string;
  amount_cents: number;
  status: "ISSUED" | "VOID";
  billing_profile: Record<string, unknown> | string;
  external_pdf_url: string | null;
  issued_at: string;
};

type PaymentRefundRow = {
  id: string;
  payment_order_id: string;
  provider: string;
  external_refund_id: string | null;
  kind: "REFUND" | "CHARGEBACK";
  fiat_cents: number;
  credit_atoms: string;
  bonus_clawback_atoms: string;
  status: "PENDING" | "SUCCEEDED" | "FAILED";
  created_at: string;
};

type RawMailJobRow = {
  id: string;
  recipient_email: string;
  template: MailJobTemplate;
  subject: string;
  payload: Record<string, unknown> | string;
  status: "PENDING" | "SENT" | "FAILED";
  attempts: number;
  next_attempt_at: string;
  last_error: string | null;
  created_at: string;
  sent_at: string | null;
};

const REDACTED_MAIL_KEYS = new Set([
  "invite_token",
  "invite_url",
  "reset_token",
  "reset_url",
  "activation_token",
  "activation_url",
  "verify_token",
  "verify_url",
  "token_hash",
  "token",
]);

function sanitizeMailPayload(raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    out[k] = REDACTED_MAIL_KEYS.has(k) ? "[redacted]" : v;
  }
  return out;
}

function hasNonEmptyString(value: unknown): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

function assertMailJobRetryable(
  existing: {
    readonly template: MailJobTemplate;
    readonly payload: Record<string, unknown> | string;
    readonly last_error: string | null;
  },
  nowMs: number,
): void {
  const payload = parseJsonField<Record<string, unknown>>(existing.payload, {});
  const effectiveTemplate: MailJobTemplate | "ALERT_NON_TOKEN" =
    existing.template === "ALERT" && payload.kind === "EMAIL_VERIFY"
      ? "EMAIL_VERIFY"
      : existing.template === "ALERT"
        ? "ALERT_NON_TOKEN"
        : existing.template;

  if (effectiveTemplate === "ALERT_NON_TOKEN") return;

  const isUsedOrSuperseded =
    existing.last_error === "superseded" ||
    payload.superseded === true ||
    (payload.used_at !== null && payload.used_at !== undefined);
  const expiresAtMs =
    typeof payload.expires_at === "string" ? Date.parse(payload.expires_at) : Number.NaN;
  const isExpired = !Number.isFinite(expiresAtMs) || expiresAtMs <= nowMs;

  if (effectiveTemplate === "PASSWORD_RESET" || effectiveTemplate === "ACCOUNT_ACTIVATION") {
    const hasToken =
      hasNonEmptyString(payload.reset_token) ||
      hasNonEmptyString(payload.reset_url) ||
      hasNonEmptyString(payload.activation_token) ||
      hasNonEmptyString(payload.activation_url);
    if (isUsedOrSuperseded || !hasToken) {
      throw new GatewayError(
        409,
        "invalid_reset_token",
        "Mail job token has been used, superseded, or scrubbed and cannot be retried",
      );
    }
    if (isExpired) {
      throw new GatewayError(
        409,
        "reset_token_expired",
        "Mail job token has expired and cannot be retried",
      );
    }
    return;
  }

  if (effectiveTemplate === "EMAIL_VERIFY") {
    const hasToken =
      hasNonEmptyString(payload.verify_token) || hasNonEmptyString(payload.verify_url);
    if (isUsedOrSuperseded || !hasToken) {
      throw new GatewayError(
        409,
        "invalid_verify_token",
        "Email verification mail job has been used, superseded, or scrubbed and cannot be retried",
      );
    }
    if (isExpired) {
      throw new GatewayError(
        409,
        "verify_token_expired",
        "Email verification mail job has expired and cannot be retried",
      );
    }
    return;
  }

  if (effectiveTemplate === "ORG_INVITE") {
    const hasToken =
      hasNonEmptyString(payload.invite_token) || hasNonEmptyString(payload.invite_url);
    if (isUsedOrSuperseded || !hasToken || isExpired) {
      throw new GatewayError(
        409,
        "invitation_not_found",
        "Organization invitation mail job is expired, superseded, or scrubbed and cannot be retried",
      );
    }
  }
}

export function registerAdminMailAndArchivesRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  const requireAdmin = createSessionMiddleware(deps.db, deps.config, "admin");

  app.get("/admin/v1/invoices", requireAdmin, async (c) => {
    const query = parseQuery(c, adminInvoicesQuerySchema);
    const rows = await deps.db<AdminInvoiceRow[]>`
      SELECT
        i.id,
        i.organization_id,
        o.name AS organization_name,
        o.slug AS organization_slug,
        i.payment_order_id,
        i.invoice_number,
        i.currency,
        i.amount_cents,
        i.status,
        i.billing_profile,
        i.external_pdf_url,
        to_char(i.issued_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS issued_at
      FROM public.invoices i
      JOIN public.organizations o ON o.id = i.organization_id
      WHERE (${query.organization_id ?? null}::uuid IS NULL OR i.organization_id = ${query.organization_id ?? null}::uuid)
        AND (${query.status ?? null}::text IS NULL OR i.status = ${query.status ?? null}::text)
      ORDER BY i.issued_at DESC, i.id DESC
      LIMIT ${query.limit}
    `;
    return c.json({
      items: rows.map((row) => ({
        ...row,
        billing_profile: parseJsonField<Record<string, unknown>>(row.billing_profile, {}),
      })),
    });
  });

  app.get("/admin/v1/orders/:orderId/refunds", requireAdmin, async (c) => {
    const orderId = requireUuid(c.req.param("orderId"), "orderId");
    const [order] = await deps.db<{ id: string }[]>`
      SELECT id FROM public.payment_orders WHERE id = ${orderId}::uuid
    `;
    if (!order) throw new GatewayError(404, "order_not_found", "Payment order not found");
    const rows = await deps.db<PaymentRefundRow[]>`
      SELECT
        id,
        payment_order_id,
        provider,
        external_refund_id,
        kind,
        fiat_cents,
        credit_atoms::text,
        bonus_clawback_atoms::text,
        status,
        to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
      FROM public.payment_refunds
      WHERE payment_order_id = ${orderId}::uuid
      ORDER BY created_at DESC, id DESC
    `;
    return c.json({ items: rows });
  });

  app.get("/admin/v1/mail-jobs", requireAdmin, async (c) => {
    const query = parseQuery(c, adminMailJobsQuerySchema);
    const rows = await deps.db<RawMailJobRow[]>`
      SELECT
        id,
        recipient_email,
        template,
        subject,
        payload,
        status,
        attempts,
        to_char(next_attempt_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS next_attempt_at,
        last_error,
        to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at,
        to_char(sent_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS sent_at
      FROM public.mail_jobs
      WHERE (${query.status ?? null}::text IS NULL OR status = ${query.status ?? null}::text)
        AND (${query.template ?? null}::text IS NULL OR template = ${query.template ?? null}::text)
      ORDER BY created_at DESC, id DESC
      LIMIT ${query.limit}
    `;
    return c.json({
      items: rows.map((row) => ({
        ...row,
        payload: sanitizeMailPayload(parseJsonField<Record<string, unknown>>(row.payload, {})),
      })),
    });
  });

  app.post("/admin/v1/mail-jobs/:jobId/retry", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const jobId = requireUuid(c.req.param("jobId"), "jobId");
    const ip = getClientIp(c);
    const updated = await deps.db.begin("isolation level read committed", async (tx) => {
      const [existing] = await tx<
        {
          id: string;
          status: string;
          template: MailJobTemplate;
          payload: Record<string, unknown> | string;
          last_error: string | null;
        }[]
      >`
        SELECT id, status, template, payload, last_error
        FROM public.mail_jobs
        WHERE id = ${jobId}::uuid
        FOR UPDATE
      `;
      if (!existing) throw new GatewayError(404, "mail_job_not_found", "Mail job not found");
      if (existing.status === "SENT") {
        throw new GatewayError(409, "mail_already_sent", "Mail job has already been sent");
      }
      assertMailJobRetryable(existing, Date.now());
      const [row] = await tx<RawMailJobRow[]>`
        UPDATE public.mail_jobs
        SET status = 'PENDING', attempts = 0, next_attempt_at = now(), last_error = NULL
        WHERE id = ${jobId}::uuid
        RETURNING
          id,
          recipient_email,
          template,
          subject,
          payload,
          status,
          attempts,
          to_char(next_attempt_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS next_attempt_at,
          last_error,
          to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at,
          to_char(sent_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS sent_at
      `;
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        action: "mail_job.retry",
        targetType: "mail_job",
        targetId: jobId,
        payload: { previous_status: existing.status },
        ip,
      });
      return row!;
    });
    return c.json({
      mail_job: {
        ...updated,
        payload: sanitizeMailPayload(parseJsonField<Record<string, unknown>>(updated.payload, {})),
      },
    });
  });
}
