import type { SQL } from "bun";
import { Hono } from "hono";
import { z } from "zod";
import { fiatCurrencySchema, GatewayError } from "@gateway/contracts";
import { recordAuditLog, type AuthUser } from "../auth.ts";
import { createConsoleDrizzle } from "../db/schema.ts";
import { syncEnterpriseMember } from "../enterprise-members.ts";
import { createUserInvitation } from "./user-invitations.ts";
import {
  parseJsonBody,
  parseLimitOffset,
  parseUuid,
  requireClientAuth,
  requirePlatformAdmin,
  type ConsoleDeps,
  type ConsoleEnv,
} from "./shared.ts";

const reason = z.string().trim().min(1).max(500);
const fields = {
  id: z.uuid(),
  name: z.string().trim().min(1).max(120),
  billing_currency: fiatCurrencySchema.default("USD"),
  purpose: reason,
};
const applySchema = z.strictObject(fields);
const decisionSchema = z.strictObject({
  operation_id: z.uuid(),
  decision: z.enum(["APPROVE", "REJECT"]),
  reason,
});
const openSchema = z.union([
  z.strictObject({ ...fields, owner_user_id: z.uuid() }),
  z.strictObject({
    ...fields,
    owner_email: z.email().max(200),
    owner_display_name: z.string().trim().min(1).max(120),
  }),
]);
type Status = "PENDING" | "APPROVED" | "REJECTED" | "WITHDRAWN";
type Application = {
  id: string;
  applicant_id: string;
  name: string;
  currency: string;
  purpose: string;
  origin: "CLIENT" | "PLATFORM";
  status: Status;
  organization_id: string | null;
  billing_account_id: string | null;
  decision_id: string | null;
  decided_by: string | null;
  decision_reason: string | null;
  created_at: Date;
  decided_at: Date | null;
  ready?: boolean;
  applicant_email?: string | null;
  applicant_display_name?: string | null;
};

const conflict = (message: string) =>
  new GatewayError(409, "enterprise_application_conflict", message);

function present(row: Application) {
  return {
    id: row.id,
    applicant_id: row.applicant_id,
    ...(row.applicant_email !== undefined ? { applicant_email: row.applicant_email } : {}),
    ...(row.applicant_display_name !== undefined
      ? { applicant_display_name: row.applicant_display_name }
      : {}),
    name: row.name,
    billing_currency: row.currency,
    purpose: row.purpose,
    origin: row.origin,
    status: row.status === "APPROVED" ? (row.ready ? "OPEN" : "OPENING") : row.status,
    organization_id: row.organization_id,
    billing_account_id: row.billing_account_id,
    decision_reason: row.decision_reason,
    created_at: row.created_at,
    decided_at: row.decided_at,
  };
}

function applicationRecords(db: SQL) {
  return db`
    SELECT e.*, e.opened_at IS NOT NULL AS ready,
      u.email AS applicant_email, u.display_name AS applicant_display_name
    FROM public.enterprise_applications e
    LEFT JOIN public.users u ON u.id = e.applicant_id
  `;
}

async function findApplication(db: SQL, id: string, applicantId?: string) {
  const [row] = await db<Application[]>`
    ${applicationRecords(db)} WHERE e.id = ${id}
      AND (${applicantId ?? null}::uuid IS NULL OR e.applicant_id = ${applicantId ?? null})
  `;
  if (!row) throw new GatewayError(404, "not_found", "Enterprise application not found");
  return row;
}

async function recordDecision(
  tx: SQL,
  application: Application,
  actor: AuthUser,
  body: z.infer<typeof decisionSchema>,
) {
  const requestedStatus = body.decision === "APPROVE" ? "APPROVED" : "REJECTED";
  if (application.status === "PENDING") {
    let organizationId: string | null = null;
    let billingAccountId: string | null = null;
    if (requestedStatus === "APPROVED") {
      const [owner] = await tx`
        SELECT 1 FROM public.users WHERE id = ${application.applicant_id} AND status = 'ACTIVE' AND NOT is_platform_admin
        FOR SHARE
      `;
      if (!owner) throw conflict("Enterprise owner must have an active account");
      organizationId = crypto.randomUUID();
      billingAccountId = crypto.randomUUID();
      await tx`
        INSERT INTO public.organizations (id, slug, name, kind, owner_user_id)
        VALUES (${organizationId}, ${`enterprise-${organizationId}`}, ${application.name}, 'ENTERPRISE', ${application.applicant_id})
      `;
      await tx`
        INSERT INTO public.org_members (org_id, user_id, role)
        VALUES (${organizationId}, ${application.applicant_id}, 'OWNER')
      `;
      await tx`
        INSERT INTO public.billing_accounts (id, org_id, gateway_billing_account_id, name, currency, enterprise_managed)
        VALUES (${billingAccountId}, ${organizationId}, ${billingAccountId},
          ${application.name}, ${application.currency}, true)
      `;
    }
    const [updated] = await tx<Application[]>`
      UPDATE public.enterprise_applications SET status = ${requestedStatus},
        organization_id = ${organizationId}, billing_account_id = ${billingAccountId},
        decision_id = ${body.operation_id}, decided_by = ${actor.id}, decision_reason = ${body.reason},
        decided_at = clock_timestamp() WHERE id = ${application.id} RETURNING *
    `;
    await recordAuditLog(createConsoleDrizzle(tx), {
      actor,
      ...(organizationId ? { orgId: organizationId } : {}),
      action: "enterprise.application_decision",
      targetType: "enterprise_application",
      targetId: application.id,
      metadata: { decision: body.decision, reason: body.reason },
    });
    return updated!;
  }
  if (
    application.status !== requestedStatus ||
    application.decision_id !== body.operation_id ||
    application.decided_by !== actor.id ||
    application.decision_reason !== body.reason
  )
    throw conflict("Enterprise application was already decided");
  return application;
}

async function finishOpening(deps: ConsoleDeps, row: Application) {
  if (row.status !== "APPROVED" || !row.organization_id) return row;
  const [owner] = await deps.db<{ scope_id: string }[]>`
    SELECT scope_id FROM public.org_members
    WHERE org_id = ${row.organization_id} AND user_id = ${row.applicant_id}
      AND NOT enterprise_synced AND NOT enterprise_removal_pending
  `;
  if (owner) await syncEnterpriseMember(deps, owner.scope_id).catch(() => undefined);
  return findApplication(deps.db, row.id);
}

export async function completePendingEnterpriseOpenings(deps: ConsoleDeps, invitationId?: string) {
  const pending = await deps.db<{ id: string }[]>`
    SELECT p.id FROM public.pending_enterprise_openings p
    JOIN public.console_user_invitations i ON i.id = p.id
    JOIN public.users owner ON owner.id = i.user_id AND owner.status = 'ACTIVE' AND NOT owner.is_platform_admin
    WHERE p.completed_at IS NULL AND i.used_at IS NOT NULL
      AND (${invitationId ?? null}::uuid IS NULL OR p.id = ${invitationId ?? null})
    ORDER BY p.created_at, p.id LIMIT 50
  `;
  for (const { id } of pending) {
    const row = await deps.db
      .begin(async (tx) => {
        const [intent] = await tx<
          {
            id: string;
            name: string;
            currency: string;
            purpose: string;
            user_id: string;
            approver_id: string;
            email: string;
            display_name: string;
          }[]
        >`
        SELECT p.id, p.name, p.currency, p.purpose, p.approver_id, i.user_id, u.email, u.display_name
        FROM public.pending_enterprise_openings p JOIN public.console_user_invitations i ON i.id = p.id
        JOIN public.users u ON u.id = p.approver_id
        WHERE p.id = ${id} AND p.completed_at IS NULL AND i.used_at IS NOT NULL
        FOR UPDATE OF p SKIP LOCKED
      `;
        if (!intent) return undefined;
        const [application] = await tx<Application[]>`
        INSERT INTO public.enterprise_applications (id, applicant_id, name, currency, purpose, origin, status)
        VALUES (${intent.id}, ${intent.user_id}, ${intent.name}, ${intent.currency}, ${intent.purpose}, 'PLATFORM', 'PENDING')
        RETURNING *
      `;
        const approved = await recordDecision(
          tx,
          application!,
          {
            id: intent.approver_id,
            email: intent.email,
            displayName: intent.display_name,
            isPlatformAdmin: true,
            status: "ACTIVE",
            sessionId: "",
            sessionScope: "ADMIN",
          },
          { operation_id: intent.id, decision: "APPROVE", reason: intent.purpose },
        );
        await tx`UPDATE public.pending_enterprise_openings SET completed_at = clock_timestamp() WHERE id = ${id}`;
        return approved;
      })
      .catch((error: unknown) => {
        if (error instanceof GatewayError && error.status === 409) return undefined;
        throw error;
      });
    if (row) await finishOpening(deps, row);
  }
}

async function pendingOpening(db: SQL, id: string) {
  const [pending] = await db`
    SELECT p.id, p.name, p.currency AS billing_currency, p.purpose, p.created_at, i.email AS owner_email,
      CASE WHEN i.revoked_at IS NOT NULL THEN 'REVOKED' WHEN i.used_at IS NOT NULL THEN 'OPENING'
        WHEN i.expires_at <= clock_timestamp() THEN 'INVITATION_EXPIRED' ELSE 'WAITING_FOR_OWNER' END AS status
    FROM public.pending_enterprise_openings p JOIN public.console_user_invitations i ON i.id = p.id
    WHERE p.id = ${id} AND p.completed_at IS NULL
  `;
  return pending;
}

export function createEnterpriseApplicationRoutes(deps: ConsoleDeps) {
  const app = new Hono<ConsoleEnv>();
  app.use("*", requireClientAuth(deps));

  app.post("/", async (c) => {
    const actor = c.get("user");
    const body = await parseJsonBody(c, applySchema);
    const id = body.id.toLowerCase();
    const row = await deps.db.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(88421011, hashtext(${id}))`;
      const [pending] = await tx`SELECT 1 FROM public.pending_enterprise_openings WHERE id = ${id}`;
      if (pending) throw new GatewayError(404, "not_found", "Enterprise application not found");
      const [inserted] = await tx<Application[]>`
        INSERT INTO public.enterprise_applications (id, applicant_id, name, currency, purpose, origin, status)
        VALUES (${id}, ${actor.id}, ${body.name}, ${body.billing_currency}, ${body.purpose}, 'CLIENT', 'PENDING')
        ON CONFLICT (id) DO NOTHING RETURNING *
      `;
      if (inserted) {
        await recordAuditLog(createConsoleDrizzle(tx), {
          actor,
          action: "enterprise.application_submit",
          targetType: "enterprise_application",
          targetId: id,
        });
        return inserted;
      }
      const existing = await findApplication(tx, id, actor.id);
      if (
        existing.origin !== "CLIENT" ||
        existing.name !== body.name ||
        existing.currency !== body.billing_currency ||
        existing.purpose !== body.purpose
      )
        throw conflict("Application ID was reused with different details");
      return existing;
    });
    return c.json(present(row), 201);
  });

  app.get("/", async (c) => {
    const { limit, offset } = parseLimitOffset(c, 50, 200);
    const rows = await deps.db<Application[]>`
      ${applicationRecords(deps.db)} WHERE e.applicant_id = ${c.get("user").id}
      ORDER BY e.created_at DESC, e.id DESC LIMIT ${limit} OFFSET ${offset}
    `;
    return c.json({ items: rows.map(present), limit, offset });
  });

  app.get("/:id", async (c) =>
    c.json(
      present(await findApplication(deps.db, parseUuid(c.req.param("id"), "id"), c.get("user").id)),
    ),
  );

  app.post("/:id/withdraw", async (c) => {
    const actor = c.get("user");
    const id = parseUuid(c.req.param("id"), "id");
    const row = await deps.db.begin(async (tx) => {
      const [current] = await tx<Application[]>`
        SELECT * FROM public.enterprise_applications WHERE id = ${id}
          AND applicant_id = ${actor.id} AND origin = 'CLIENT' FOR UPDATE
      `;
      if (!current) throw new GatewayError(404, "not_found", "Enterprise application not found");
      if (current.status === "WITHDRAWN") return current;
      if (current.status !== "PENDING")
        throw conflict("Only a pending application can be withdrawn");
      const [updated] = await tx<Application[]>`
        UPDATE public.enterprise_applications SET status = 'WITHDRAWN', decided_at = clock_timestamp()
        WHERE id = ${id} RETURNING *
      `;
      await recordAuditLog(createConsoleDrizzle(tx), {
        actor,
        action: "enterprise.application_withdraw",
        targetType: "enterprise_application",
        targetId: id,
      });
      return updated!;
    });
    return c.json(present(row));
  });
  return app;
}

export function createAdminEnterpriseApplicationRoutes(deps: ConsoleDeps) {
  const app = new Hono<ConsoleEnv>();
  const admin = requirePlatformAdmin(deps);
  app.use("/enterprise-applications", admin);
  app.use("/enterprise-applications/*", admin);
  app.use("/enterprise-openings", admin);
  app.use("/enterprise-openings/*", admin);

  app.get("/enterprise-applications", async (c) => {
    const { limit, offset } = parseLimitOffset(c, 50, 200);
    const filter = z
      .enum(["PENDING", "APPROVED", "REJECTED", "WITHDRAWN"])
      .optional()
      .safeParse(c.req.query("status"));
    if (!filter.success)
      throw new GatewayError(400, "validation_error", "Invalid application status");
    const rows = await deps.db<Application[]>`
      ${applicationRecords(deps.db)}
      WHERE (${filter.data ?? null}::text IS NULL OR e.status = ${filter.data ?? null})
      ORDER BY e.created_at DESC, e.id DESC LIMIT ${limit} OFFSET ${offset}
    `;
    return c.json({ items: rows.map(present), limit, offset });
  });

  app.post("/enterprise-applications/:id/decision", async (c) => {
    const id = parseUuid(c.req.param("id"), "id");
    const body = await parseJsonBody(c, decisionSchema);
    const row = await deps.db.begin(async (tx) => {
      const [application] = await tx<Application[]>`
        SELECT * FROM public.enterprise_applications WHERE id = ${id} AND origin = 'CLIENT' FOR UPDATE
      `;
      if (!application)
        throw new GatewayError(404, "not_found", "Enterprise application not found");
      return recordDecision(tx, application, c.get("user"), {
        ...body,
        operation_id: body.operation_id.toLowerCase(),
      });
    });
    const opened = await finishOpening(deps, row);
    return c.json(present(opened), opened.status === "APPROVED" && !opened.ready ? 202 : 200);
  });

  app.post("/enterprise-openings", async (c) => {
    const actor = c.get("user");
    const body = await parseJsonBody(c, openSchema);
    const id = body.id.toLowerCase();
    if ("owner_email" in body) {
      await deps.db.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(88421011, hashtext(${id}))`;
        const [application] = await tx`
          SELECT 1 FROM public.enterprise_applications WHERE id = ${id}
            AND NOT EXISTS (SELECT 1 FROM public.pending_enterprise_openings WHERE id = ${id})
        `;
        if (application) throw conflict("Opening ID is already used by another application");
        await createUserInvitation(
          tx,
          deps.config,
          actor.id,
          {
            id,
            email: body.owner_email,
            display_name: body.owner_display_name,
          },
          body.name,
        );
        const [inserted] = await tx`
          INSERT INTO public.pending_enterprise_openings (id, name, currency, purpose, approver_id)
          VALUES (${id}, ${body.name}, ${body.billing_currency}, ${body.purpose}, ${actor.id})
          ON CONFLICT (id) DO NOTHING RETURNING id
        `;
        if (!inserted) {
          const [existing] = await tx`
            SELECT 1 FROM public.pending_enterprise_openings WHERE id = ${id}
              AND name = ${body.name} AND currency = ${body.billing_currency} AND purpose = ${body.purpose}
              AND approver_id = ${actor.id}
          `;
          if (!existing) throw conflict("Opening ID was reused with different details");
        } else {
          await recordAuditLog(createConsoleDrizzle(tx), {
            actor,
            action: "enterprise.opening_approve",
            targetType: "enterprise_opening",
            targetId: id,
            metadata: { reason: body.purpose },
          });
        }
      });
      const pending = await pendingOpening(deps.db, id);
      return pending
        ? c.json(pending, 202)
        : c.json(present(await findApplication(deps.db, id)), 200);
    }
    const ownerId = body.owner_user_id.toLowerCase();
    const row = await deps.db.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(88421011, hashtext(${id}))`;
      const [pending] = await tx`SELECT 1 FROM public.pending_enterprise_openings WHERE id = ${id}`;
      if (pending) throw conflict("Opening ID is already reserved for an email invitation");
      const [existing] = await tx<Application[]>`
        SELECT * FROM public.enterprise_applications WHERE id = ${id} FOR UPDATE
      `;
      const application =
        existing ??
        (
          await tx<Application[]>`
        INSERT INTO public.enterprise_applications (id, applicant_id, name, currency, purpose, origin, status)
        SELECT ${id}, u.id, ${body.name}, ${body.billing_currency}, ${body.purpose}, 'PLATFORM', 'PENDING'
        FROM public.users u WHERE u.id = ${ownerId} AND u.status = 'ACTIVE' AND NOT u.is_platform_admin
        RETURNING *
      `
        )[0];
      if (!application) throw new GatewayError(404, "not_found", "Active user not found");
      if (
        application.origin !== "PLATFORM" ||
        application.applicant_id !== ownerId ||
        application.name !== body.name ||
        application.currency !== body.billing_currency ||
        application.purpose !== body.purpose
      )
        throw conflict("Opening ID was reused with different details");
      return recordDecision(tx, application, actor, {
        operation_id: id,
        decision: "APPROVE",
        reason: body.purpose,
      });
    });
    const opened = await finishOpening(deps, row);
    return c.json(present(opened), opened.ready ? 201 : 202);
  });

  app.get("/enterprise-openings/:id", async (c) => {
    const id = parseUuid(c.req.param("id"), "id");
    const pending = await pendingOpening(deps.db, id);
    return c.json(pending ?? present(await findApplication(deps.db, id)));
  });
  return app;
}
