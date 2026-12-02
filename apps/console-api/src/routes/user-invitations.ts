import type { SQL } from "bun";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { GatewayError } from "@gateway/contracts";
import { generateOpaqueToken, recordAuditLog, sha256Hex } from "../auth.ts";
import { createConsoleDrizzle } from "../db/schema.ts";
import { cancelInvitationMail, queueInvitationMail, requireMail } from "../mail.ts";
import {
  parseJsonBody,
  parseLimitOffset,
  parseUuid,
  requirePlatformAdmin,
  type ConsoleDeps,
  type ConsoleEnv,
} from "./shared.ts";

export const userInvitationSchema = z.strictObject({
  id: z.uuid(),
  email: z.email().max(200),
  display_name: z.string().trim().min(1).max(120),
});

type Invite = {
  id: string;
  email: string;
  display_name: string;
  kind: "ACCOUNT" | "ENTERPRISE_OWNER";
  expires_at: Date;
  revoked_at: Date | null;
  used_at: Date | null;
};

export async function createUserInvitation(
  tx: SQL,
  config: ConsoleDeps["config"],
  actorId: string,
  input: z.infer<typeof userInvitationSchema>,
  enterpriseName?: string,
) {
  const mail = requireMail(config);
  const id = input.id.toLowerCase();
  const email = input.email.toLowerCase();
  const kind = enterpriseName === undefined ? "ACCOUNT" : "ENTERPRISE_OWNER";
  if (email === config.bootstrapAdminEmail)
    throw new GatewayError(403, "forbidden", "Email is reserved");
  await tx`SELECT pg_advisory_xact_lock(88421009, hashtext(${email}))`;
  const [existing] = await tx<Invite[]>`
    SELECT id, email, display_name, kind, expires_at, revoked_at, used_at
    FROM public.console_user_invitations WHERE id = ${id} FOR UPDATE
  `;
  if (existing) {
    if (
      existing.email !== email ||
      existing.display_name !== input.display_name ||
      existing.kind !== kind
    ) {
      throw new GatewayError(409, "invitation_conflict", "Invitation ID has different details");
    }
    return { ...existing, replayed: true };
  }
  const [user] = await tx`SELECT status FROM public.users WHERE email = ${email}`;
  if (user && user.status !== "PENDING_ACTIVATION")
    throw new GatewayError(409, "email_exists", "An account with this email already exists");
  await tx`
    UPDATE public.console_user_invitations SET revoked_at = clock_timestamp()
    WHERE email = ${email} AND used_at IS NULL AND revoked_at IS NULL
      AND expires_at <= clock_timestamp()
  `;
  const token = generateOpaqueToken("stg_act_");
  const [row] = await tx<Invite[]>`
    INSERT INTO public.console_user_invitations (id, email, display_name, kind, created_by, token_hash, expires_at)
    VALUES (${id}, ${email}, ${input.display_name}, ${kind}, ${actorId}, ${sha256Hex(token)},
      clock_timestamp() + interval '24 hours')
    ON CONFLICT DO NOTHING RETURNING id, email, display_name, kind, expires_at, revoked_at, used_at
  `;
  if (!row)
    throw new GatewayError(
      409,
      "invitation_conflict",
      "An invitation is already open for this email",
    );
  await queueInvitationMail(tx, mail, {
    kind: "ACCOUNT_ACTIVATION",
    id,
    email,
    expiresAt: row.expires_at,
    token,
    ...(enterpriseName === undefined
      ? {}
      : { details: `Activate your account and accept ownership of ${enterpriseName}.` }),
  });
  return { ...row, replayed: false };
}

export function createAdminUserInvitationRoutes(deps: ConsoleDeps) {
  const app = new Hono<ConsoleEnv>();
  const admin = requirePlatformAdmin(deps);
  app.post("/users", admin, async (c) => {
    const body = await parseJsonBody(c, userInvitationSchema);
    const actor = c.get("user");
    const email = body.email.toLowerCase();
    if (email === deps.config.bootstrapAdminEmail)
      throw new GatewayError(403, "forbidden", "Email is reserved");
    const result = await deps.db.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(88421009, hashtext(${email}))`;
      const [inserted] = await tx`
        INSERT INTO public.users (id, email, display_name, status)
        VALUES (${body.id}, ${email}, ${body.display_name}, 'PENDING_ACTIVATION')
        ON CONFLICT DO NOTHING RETURNING id, email, display_name, status
      `;
      if (!inserted) {
        const [existing] = await tx`
          SELECT id, email, display_name, status FROM public.users WHERE id = ${body.id} AND email = ${email}
        `;
        if (
          !existing ||
          (existing.status === "PENDING_ACTIVATION" && existing.display_name !== body.display_name)
        )
          throw new GatewayError(409, "user_conflict", "User ID or email is already in use");
        return { user: existing, replayed: true };
      }
      await recordAuditLog(createConsoleDrizzle(tx), {
        actor,
        action: "admin.user_create",
        targetType: "user",
        targetId: String(inserted.id),
      });
      return { user: inserted, replayed: false };
    });
    return c.json(result.user, result.replayed ? 200 : 201);
  });
  app.post("/user-invitations", admin, async (c: Context<ConsoleEnv>) => {
    const body = await parseJsonBody(c, userInvitationSchema);
    const actor = c.get("user");
    const result = await deps.db.begin(async (tx) => {
      const invite = await createUserInvitation(tx, deps.config, actor.id, body);
      if (!invite.replayed) {
        await recordAuditLog(createConsoleDrizzle(tx), {
          actor,
          action: "admin.user_invite",
          targetType: "user_invitation",
          targetId: invite.id,
        });
      }
      return invite;
    });
    return c.json(result, result.replayed ? 200 : 201);
  });
  app.get("/user-invitations", admin, async (c) => {
    const { limit, offset } = parseLimitOffset(c, 50, 200);
    const items = await deps.db`
      SELECT i.id, i.email, i.display_name, i.kind, i.created_at, i.expires_at, i.used_at, i.revoked_at,
        CASE WHEN i.used_at IS NOT NULL THEN 'ACTIVE' WHEN i.revoked_at IS NOT NULL THEN 'REVOKED'
          WHEN i.expires_at <= clock_timestamp() THEN 'EXPIRED' ELSE 'PENDING' END AS status,
        CASE WHEN j.sent_at IS NOT NULL THEN 'SENT'
          WHEN i.revoked_at IS NOT NULL THEN 'CANCELLED'
          WHEN j.ciphertext IS NOT NULL THEN 'PENDING' ELSE 'FAILED' END AS delivery_status
      FROM public.console_user_invitations i
      LEFT JOIN LATERAL (
        SELECT sent_at, ciphertext FROM public.console_mail_jobs
        WHERE resource_id = i.id AND kind = 'ACCOUNT_ACTIVATION' ORDER BY created_at DESC LIMIT 1
      ) j ON true
      ORDER BY i.created_at DESC, i.id DESC LIMIT ${limit} OFFSET ${offset}
    `;
    return c.json({ items, limit, offset });
  });

  app.post("/user-invitations/:id/revoke", admin, async (c) => {
    const actor = c.get("user");
    const id = parseUuid(c.req.param("id"), "id");
    await deps.db.begin(async (tx) => {
      const [row] = await tx`
        UPDATE public.console_user_invitations SET revoked_at = clock_timestamp()
        WHERE id = ${id} AND used_at IS NULL AND revoked_at IS NULL RETURNING id
      `;
      if (!row) throw new GatewayError(404, "not_found", "Pending user invitation not found");
      await cancelInvitationMail(tx, id, "ACCOUNT_ACTIVATION");
      await recordAuditLog(createConsoleDrizzle(tx), {
        actor,
        action: "admin.user_invite_revoke",
        targetType: "user_invitation",
        targetId: id,
      });
    });
    return c.json({ id, revoked: true });
  });

  app.post("/user-invitations/:id/resend", admin, async (c) => {
    const mail = requireMail(deps.config);
    const actor = c.get("user");
    const id = parseUuid(c.req.param("id"), "id");
    const token = generateOpaqueToken("stg_act_");
    const result = await deps.db.begin(async (tx) => {
      const [row] = await tx<(Invite & { enterprise_name: string | null })[]>`
        UPDATE public.console_user_invitations i
        SET token_hash = ${sha256Hex(token)}, expires_at = clock_timestamp() + interval '24 hours'
        WHERE id = ${id} AND used_at IS NULL AND revoked_at IS NULL
        RETURNING id, email, display_name, kind, expires_at, revoked_at, used_at,
          (SELECT p.name FROM public.pending_enterprise_openings p WHERE p.id = i.id) AS enterprise_name
      `;
      if (!row) throw new GatewayError(404, "not_found", "Pending user invitation not found");
      await cancelInvitationMail(tx, id, "ACCOUNT_ACTIVATION");
      await queueInvitationMail(tx, mail, {
        kind: "ACCOUNT_ACTIVATION",
        id,
        email: row.email,
        expiresAt: row.expires_at,
        token,
        ...(row.enterprise_name === null
          ? {}
          : { details: `Activate your account and accept ownership of ${row.enterprise_name}.` }),
      });
      await recordAuditLog(createConsoleDrizzle(tx), {
        actor,
        action: "admin.user_invite_resend",
        targetType: "user_invitation",
        targetId: id,
      });
      return row;
    });
    return c.json(result);
  });
  return app;
}
