import {
  GatewayError,
  updateProfilePasswordInputSchema,
  type AuthUserView,
  type SessionView,
} from "@gateway/contracts";
import type { SessionAudience, UserRole } from "@gateway/db";
import type { Hono, MiddlewareHandler } from "hono";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import {
  createSqlUpdateBuilder,
  getClientIp,
  RateLimitExceededError,
  readRawJsonObject,
  requireUuid,
  TS_ISO_FMT,
  writeAuditLog,
} from "../http.ts";
import {
  appendSetCookie,
  clearHostOnlyCookie,
  getSessionCookieName,
  hashPassword,
  verifyPassword,
} from "../security.ts";

export type UserAuthRow = {
  id: string;
  email: string;
  email_verified: boolean;
  password_hash: string | null;
  name: string;
  avatar_url: string | null;
  role: UserRole;
  disabled: boolean;
  created_at: string;
};

export function toUserView(row: UserAuthRow): AuthUserView {
  return {
    id: row.id,
    email: row.email,
    email_verified: row.email_verified,
    name: row.name,
    avatar_url: row.avatar_url,
    role: row.role,
    disabled: row.disabled,
    created_at: row.created_at,
  };
}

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
    const rawBody = await readRawJsonObject(c);
    if (
      rawBody.name === undefined &&
      rawBody.new_password === undefined &&
      Object.keys(rawBody).every(
        (key) => key === "current_password" || key === "revoke_other_sessions",
      )
    ) {
      throw new GatewayError(400, "empty_profile_update", "Provide name or new_password to update");
    }
    const input = updateProfilePasswordInputSchema.parse(rawBody);

    const [current] = await deps.db<{ id: string; password_hash: string | null }[]>`
      SELECT id, password_hash
      FROM public.users
      WHERE id = ${auth.user.id}::uuid
    `;
    if (!current) {
      throw new GatewayError(404, "user_not_found", "User not found");
    }

    const ip = getClientIp(c);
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
        const rateLimitInput = {
          scope: audience,
          ip: ip ?? "unknown",
          email: auth.user.email,
        };
        const decision = await deps.authRateLimiter.checkAndConsumeAttempt(rateLimitInput);
        if (!decision.allowed) {
          throw new RateLimitExceededError(
            "Too many password verification attempts; please try again later",
            decision.retryAfterSec,
          );
        }
        const ok = await verifyPassword(input.current_password, current.password_hash);
        if (!ok) {
          await deps.authRateLimiter.recordFailure(rateLimitInput);
          throw new GatewayError(401, "invalid_current_password", "Current password is incorrect");
        }
        await deps.authRateLimiter.recordSuccess(rateLimitInput);
      }
      nextPasswordHash = await hashPassword(input.new_password);
    }

    const outcome = await deps.db.begin("isolation level read committed", async (tx) => {
      const update = createSqlUpdateBuilder();
      if (input.name !== undefined) update.set("name", input.name);
      if (nextPasswordHash !== undefined) update.set("password_hash", nextPasswordHash);
      const userIdParam = update.addParam(auth.user.id);
      const passwordGuard =
        nextPasswordHash !== undefined
          ? ` AND password_hash IS NOT DISTINCT FROM ${update.addParam(current.password_hash)}`
          : "";
      const [user] = await tx.unsafe<AuthUserView[]>(
        `UPDATE public.users
         SET ${update.toSetClause()}
         WHERE id = ${userIdParam}::uuid${passwordGuard}
         RETURNING
           id,
           email,
           email_verified,
           name,
           avatar_url,
           role,
           disabled,
           to_char(created_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS created_at`,
        update.params,
      );
      if (!user) {
        if (nextPasswordHash !== undefined) {
          const [stillExists] = await tx<{ id: string }[]>`
            SELECT id FROM public.users WHERE id = ${auth.user.id}::uuid
          `;
          if (stillExists) {
            throw new GatewayError(
              401,
              "invalid_current_password",
              "Password was modified concurrently; please retry",
            );
          }
        }
        throw new GatewayError(404, "user_not_found", "User not found");
      }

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
