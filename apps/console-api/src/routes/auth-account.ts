import { GatewayError, type AuthUserView, type SessionView } from "@gateway/contracts";
import type { SessionAudience } from "@gateway/db";
import type { Hono, MiddlewareHandler } from "hono";
import { z } from "zod";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import { getClientIp, parseJsonBody, requireUuid, TS_ISO_FMT, writeAuditLog } from "../http.ts";
import {
  appendSetCookie,
  clearHostOnlyCookie,
  getSessionCookieName,
  hashPassword,
  verifyPassword,
} from "../security.ts";

const updateAccountProfileSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    current_password: z.string().min(1).max(128).optional(),
    new_password: z.string().min(8).max(128).optional(),
    revoke_other_sessions: z.boolean().default(false),
  })
  .strict();

export function registerAccountSecurityRoutes(
  app: Hono<ConsoleEnv>,
  deps: ConsoleDeps,
  options: {
    readonly prefix: "/api/v1" | "/admin/v1";
    readonly audience: SessionAudience;
    readonly requireAuth: MiddlewareHandler<ConsoleEnv>;
  },
): void {
  const { prefix, audience, requireAuth } = options;

  app.patch(`${prefix}/auth/me`, requireAuth, async (c) => {
    const auth = c.get("auth")!;
    const input = await parseJsonBody(c, updateAccountProfileSchema);
    if (input.name === undefined && input.new_password === undefined) {
      throw new GatewayError(400, "empty_profile_update", "Provide name or new_password to update");
    }

    const [current] = await deps.db<{ id: string; password_hash: string | null }[]>`
      SELECT id, password_hash
      FROM public.users
      WHERE id = ${auth.user.id}::uuid
    `;
    if (!current) {
      throw new GatewayError(404, "user_not_found", "User not found");
    }

    let nextPasswordHash: string | undefined;
    if (input.new_password !== undefined) {
      if (current.password_hash !== null) {
        if (!input.current_password) {
          throw new GatewayError(
            400,
            "current_password_required",
            "current_password is required when changing password",
          );
        }
        const ok = await verifyPassword(input.current_password, current.password_hash);
        if (!ok) {
          throw new GatewayError(401, "invalid_current_password", "Current password is incorrect");
        }
      }
      nextPasswordHash = await hashPassword(input.new_password);
    }

    const ip = getClientIp(c);
    const outcome = await deps.db.begin("isolation level read committed", async (tx) => {
      const sets: string[] = [];
      const params: unknown[] = [];
      const push = (col: string, val: unknown) => {
        params.push(val);
        sets.push(`${col} = $${params.length}`);
      };
      if (input.name !== undefined) push("name", input.name);
      if (nextPasswordHash !== undefined) push("password_hash", nextPasswordHash);
      params.push(auth.user.id);
      const [user] = await tx.unsafe<AuthUserView[]>(
        `UPDATE public.users
         SET ${sets.join(", ")}
         WHERE id = $${params.length}::uuid
         RETURNING
           id,
           email,
           email_verified,
           name,
           avatar_url,
           role,
           disabled,
           to_char(created_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS created_at`,
        params,
      );
      if (!user) throw new GatewayError(404, "user_not_found", "User not found");

      let revokedOtherSessions = 0;
      if (input.revoke_other_sessions) {
        const deleted = await tx<{ id: string }[]>`
          DELETE FROM public.sessions
          WHERE user_id = ${auth.user.id}::uuid
            AND id <> ${auth.session.id}::uuid
          RETURNING id
        `;
        revokedOtherSessions = deleted.length;
      }

      const updatedFields: string[] = [];
      if (input.name !== undefined) updatedFields.push("name");
      if (nextPasswordHash !== undefined) updatedFields.push("password");

      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        action: nextPasswordHash !== undefined ? "auth.password_change" : "auth.profile_update",
        targetType: "user",
        targetId: auth.user.id,
        payload: {
          audience,
          password_updated: nextPasswordHash !== undefined,
          revoked_other_sessions: revokedOtherSessions,
          updated_fields: updatedFields,
        },
        ip,
      });
      return { user, revokedOtherSessions };
    });

    return c.json({
      user: outcome.user,
      session: auth.session,
      password_updated: nextPasswordHash !== undefined,
      revoked_other_sessions: outcome.revokedOtherSessions,
      request_ip: ip,
    });
  });

  app.get(`${prefix}/auth/sessions`, requireAuth, async (c) => {
    const auth = c.get("auth")!;
    const rows = await deps.db<SessionView[]>`
      SELECT
        id,
        audience,
        ip,
        user_agent,
        (id = ${auth.session.id}::uuid) AS current,
        to_char(expires_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS expires_at,
        to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
      FROM public.sessions
      WHERE user_id = ${auth.user.id}::uuid
        AND expires_at > now()
      ORDER BY created_at DESC, id DESC
    `;
    return c.json({ items: rows });
  });

  app.delete(`${prefix}/auth/sessions/:sessionId`, requireAuth, async (c) => {
    const auth = c.get("auth")!;
    const sessionId = requireUuid(c.req.param("sessionId"), "sessionId");
    const ip = getClientIp(c);
    const selfRevoke = sessionId === auth.session.id;
    await deps.db.begin("isolation level read committed", async (tx) => {
      const deleted = await tx<{ id: string }[]>`
        DELETE FROM public.sessions
        WHERE id = ${sessionId}::uuid
          AND user_id = ${auth.user.id}::uuid
        RETURNING id
      `;
      if (deleted.length === 0) {
        throw new GatewayError(404, "session_not_found", "Session not found");
      }
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        action: "auth.session_revoke",
        targetType: "session",
        targetId: sessionId,
        payload: {
          audience,
          session_id: sessionId,
          self_revoke: selfRevoke,
        },
        ip,
      });
    });
    if (selfRevoke) {
      const cookieName = getSessionCookieName(audience, deps.config.insecureLocalDev);
      appendSetCookie(c, clearHostOnlyCookie(cookieName, deps.config.insecureLocalDev));
    }
    return c.json({ revoked: true, session_id: sessionId });
  });
}
