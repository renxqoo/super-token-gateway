import { emailLoginInputSchema, GatewayError, type AuthUserView } from "@gateway/contracts";
import type { UserRole } from "@gateway/db";
import type { Hono } from "hono";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import {
  getClientIp,
  parseJsonBody,
  RateLimitExceededError,
  TS_ISO_FMT,
  writeAuditLog,
} from "../http.ts";
import { registerAccountSecurityRoutes } from "./auth-account.ts";
import {
  appendSetCookie,
  clearHostOnlyCookie,
  createSessionMiddleware,
  createSessionRecord,
  getDummyPasswordHash,
  getSessionCookieName,
  revokePriorSessionCookie,
  verifyPassword,
} from "../security.ts";

type AdminUserRow = {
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

function toUserView(row: AdminUserRow): AuthUserView {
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

export function registerAdminAuthRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  const requireAdmin = createSessionMiddleware(deps.db, deps.config, "admin");

  app.post("/admin/v1/auth/login", async (c) => {
    const input = await parseJsonBody(c, emailLoginInputSchema);
    const ip = getClientIp(c);
    const userAgent = c.req.header("user-agent")?.slice(0, 512) ?? null;
    const rateLimitIp = ip ?? "unknown";

    const decision = await deps.authRateLimiter.checkAndConsumeAttempt({
      scope: "admin",
      ip: rateLimitIp,
      email: input.email,
    });
    if (!decision.allowed) {
      await writeAuditLog(deps.db, {
        actorUserId: null,
        action: "admin_auth.login_failed",
        targetType: "admin_auth",
        targetId: input.email,
        payload: {
          email: input.email,
          reason: decision.reason,
          retry_after_sec: decision.retryAfterSec,
          ip,
          user_agent: userAgent,
        },
        ip,
      });
      throw new RateLimitExceededError(
        "Too many login attempts; please try again later",
        decision.retryAfterSec,
      );
    }

    const [row] = await deps.db<AdminUserRow[]>`
      SELECT
        id,
        email,
        email_verified,
        password_hash,
        name,
        avatar_url,
        role,
        disabled,
        to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
      FROM public.users
      WHERE email = ${input.email}
    `;
    const hashToVerify = row?.password_hash ?? (await getDummyPasswordHash());
    const valid = await verifyPassword(input.password, hashToVerify);
    if (!row || !row.password_hash || !valid) {
      await deps.authRateLimiter.recordFailure({
        scope: "admin",
        ip: rateLimitIp,
        email: input.email,
      });
      await writeAuditLog(deps.db, {
        actorUserId: row?.id ?? null,
        action: "admin_auth.login_failed",
        targetType: "admin_auth",
        targetId: row?.id ?? input.email,
        payload: {
          email: input.email,
          reason: "invalid_credentials",
          ip,
          user_agent: userAgent,
        },
        ip,
      });
      throw new GatewayError(401, "invalid_credentials", "Invalid email or password");
    }
    if (row.disabled) {
      await deps.authRateLimiter.recordFailure({
        scope: "admin",
        ip: rateLimitIp,
        email: input.email,
      });
      await writeAuditLog(deps.db, {
        actorUserId: row.id,
        action: "admin_auth.login_failed",
        targetType: "admin_auth",
        targetId: row.id,
        payload: {
          email: input.email,
          reason: "account_disabled",
          ip,
          user_agent: userAgent,
        },
        ip,
      });
      throw new GatewayError(403, "account_disabled", "User account is disabled");
    }
    if (row.role !== "SUPER_ADMIN") {
      await deps.authRateLimiter.recordFailure({
        scope: "admin",
        ip: rateLimitIp,
        email: input.email,
      });
      await writeAuditLog(deps.db, {
        actorUserId: row.id,
        action: "admin_auth.login_failed",
        targetType: "admin_auth",
        targetId: row.id,
        payload: {
          email: input.email,
          reason: "forbidden",
          ip,
          user_agent: userAgent,
        },
        ip,
      });
      throw new GatewayError(403, "forbidden", "Super administrator privileges required");
    }
    await deps.authRateLimiter.recordSuccess({
      scope: "admin",
      ip: rateLimitIp,
      email: input.email,
    });
    await revokePriorSessionCookie({
      sql: deps.db,
      config: deps.config,
      audience: "admin",
      cookieHeader: c.req.header("cookie"),
    });
    const sessionResult = await createSessionRecord({
      sql: deps.db,
      config: deps.config,
      userId: row.id,
      audience: "admin",
      ip,
      userAgent,
    });
    await writeAuditLog(deps.db, {
      actorUserId: row.id,
      action: "admin_auth.login_success",
      targetType: "admin_auth",
      targetId: row.id,
      payload: {
        email: row.email,
        ip,
        user_agent: userAgent,
      },
      ip,
    });
    appendSetCookie(c, sessionResult.cookieHeader);
    return c.json({ user: toUserView(row), session: sessionResult.session });
  });

  app.post("/admin/v1/auth/logout", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const ip = getClientIp(c);
    const userAgent = c.req.header("user-agent")?.slice(0, 512) ?? null;
    await deps.db`DELETE FROM public.sessions WHERE id = ${auth.session.id}::uuid`;
    await writeAuditLog(deps.db, {
      actorUserId: auth.user.id,
      action: "admin_auth.logout",
      targetType: "session",
      targetId: auth.session.id,
      payload: {
        session_id: auth.session.id,
        ip,
        user_agent: userAgent,
      },
      ip,
    });
    const cookieName = getSessionCookieName("admin", deps.config.insecureLocalDev);
    appendSetCookie(c, clearHostOnlyCookie(cookieName, deps.config.insecureLocalDev));
    return c.json({ ok: true });
  });

  app.get("/admin/v1/auth/me", requireAdmin, (c) => {
    const auth = c.get("auth")!;
    return c.json({ user: auth.user, session: auth.session });
  });

  registerAccountSecurityRoutes(app, deps, {
    prefix: "/admin/v1",
    audience: "admin",
    requireAuth: requireAdmin,
  });
}
