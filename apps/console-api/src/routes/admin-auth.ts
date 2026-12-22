import { emailLoginInputSchema, GatewayError, type AuthUserView } from "@gateway/contracts";
import type { UserRole } from "@gateway/db";
import type { Hono } from "hono";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import { getClientIp, parseJsonBody, TS_ISO_FMT } from "../http.ts";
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
      throw new GatewayError(401, "invalid_credentials", "Invalid email or password");
    }
    if (row.disabled) {
      throw new GatewayError(403, "account_disabled", "User account is disabled");
    }
    if (row.role !== "SUPER_ADMIN") {
      throw new GatewayError(403, "forbidden", "Super administrator privileges required");
    }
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
      ip: getClientIp(c),
      userAgent: c.req.header("user-agent")?.slice(0, 512) ?? null,
    });
    appendSetCookie(c, sessionResult.cookieHeader);
    return c.json({ user: toUserView(row), session: sessionResult.session });
  });

  app.post("/admin/v1/auth/logout", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    await deps.db`DELETE FROM public.sessions WHERE id = ${auth.session.id}::uuid`;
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
