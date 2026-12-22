import {
  emailLoginInputSchema,
  emailRegisterInputSchema,
  GatewayError,
  type AuthUserView,
  type OrganizationView,
} from "@gateway/contracts";
import type { OAuthProvider, UserRole } from "@gateway/db";
import type { Hono } from "hono";
import {
  createOrgWithWalletInTx,
  maybeApplySignupBonus,
  readDefaultSettlementCurrency,
  resolveReferralOrgId,
  type ConsoleDeps,
  type ConsoleEnv,
} from "../deps.ts";
import { getClientIp, parseJsonBody, TS_ISO_FMT } from "../http.ts";
import { registerOAuthRoutes } from "../oauth.ts";
import { registerAccountSecurityRoutes } from "./auth-account.ts";
import {
  appendSetCookie,
  clearHostOnlyCookie,
  createSessionMiddleware,
  createSessionRecord,
  getDummyPasswordHash,
  getSessionCookieName,
  hashPassword,
  revokePriorSessionCookie,
  verifyPassword,
} from "../security.ts";

type UserAuthRow = {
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

type OAuthAccountRow = {
  id: string;
  provider: OAuthProvider;
  email: string;
  created_at: string;
};

function toUserView(row: UserAuthRow): AuthUserView {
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

export function registerClientAuthRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  const requireClient = createSessionMiddleware(deps.db, deps.config, "client");

  app.post("/api/v1/auth/register", async (c) => {
    const input = await parseJsonBody(c, emailRegisterInputSchema);
    const passwordHash = await hashPassword(input.password);
    const ip = getClientIp(c);
    const userAgent = c.req.header("user-agent")?.slice(0, 512) ?? null;

    const result = await deps.db.begin("isolation level read committed", async (tx) => {
      const [existing] = await tx<{ id: string }[]>`
        SELECT id FROM public.users WHERE email = ${input.email}
      `;
      if (existing) {
        throw new GatewayError(409, "email_already_registered", "Email is already registered");
      }
      const referredByOrgId = input.referral_code
        ? await resolveReferralOrgId(tx, input.referral_code)
        : null;
      if (input.referral_code && !referredByOrgId) {
        throw new GatewayError(400, "invalid_referral_code", "Referral code is invalid");
      }
      const currency = input.settlement_currency ?? (await readDefaultSettlementCurrency(tx));
      const [userRow] = await tx<UserAuthRow[]>`
        INSERT INTO public.users (email, email_verified, password_hash, name, role)
        VALUES (${input.email}, false, ${passwordHash}, ${input.name}, 'USER')
        RETURNING
          id,
          email,
          email_verified,
          password_hash,
          name,
          avatar_url,
          role,
          disabled,
          to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
      `;
      const createdOrg = await createOrgWithWalletInTx(tx, {
        ownerUserId: userRow!.id,
        name: `${input.name}'s Workspace`,
        kind: "PERSONAL",
        settlementCurrency: currency,
        referredByOrgId,
      });
      const [orgRow] = await tx<OrganizationView[]>`
        SELECT
          id,
          name,
          slug,
          kind,
          settlement_currency,
          referral_code,
          referred_by_org_id,
          min_balance_atoms::text,
          max_concurrency,
          disabled,
          to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
        FROM public.organizations
        WHERE id = ${createdOrg.id}::uuid
      `;
      await revokePriorSessionCookie({
        sql: tx,
        config: deps.config,
        audience: "client",
        cookieHeader: c.req.header("cookie"),
      });
      const sessionResult = await createSessionRecord({
        sql: tx,
        config: deps.config,
        userId: userRow!.id,
        audience: "client",
        ip,
        userAgent,
      });
      return {
        user: toUserView(userRow!),
        organization: orgRow!,
        session: sessionResult.session,
        cookieHeader: sessionResult.cookieHeader,
        currency,
      };
    });

    await maybeApplySignupBonus(deps, result.organization.id, result.currency);
    appendSetCookie(c, result.cookieHeader);
    return c.json(
      {
        user: result.user,
        session: result.session,
        organization: result.organization,
      },
      201,
    );
  });

  app.post("/api/v1/auth/login", async (c) => {
    const input = await parseJsonBody(c, emailLoginInputSchema);
    const [row] = await deps.db<UserAuthRow[]>`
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
    await revokePriorSessionCookie({
      sql: deps.db,
      config: deps.config,
      audience: "client",
      cookieHeader: c.req.header("cookie"),
    });
    const sessionResult = await createSessionRecord({
      sql: deps.db,
      config: deps.config,
      userId: row.id,
      audience: "client",
      ip: getClientIp(c),
      userAgent: c.req.header("user-agent")?.slice(0, 512) ?? null,
    });
    appendSetCookie(c, sessionResult.cookieHeader);
    return c.json({ user: toUserView(row), session: sessionResult.session });
  });

  app.post("/api/v1/auth/logout", requireClient, async (c) => {
    const auth = c.get("auth")!;
    await deps.db`DELETE FROM public.sessions WHERE id = ${auth.session.id}::uuid`;
    const cookieName = getSessionCookieName("client", deps.config.insecureLocalDev);
    appendSetCookie(c, clearHostOnlyCookie(cookieName, deps.config.insecureLocalDev));
    return c.json({ ok: true });
  });

  app.get("/api/v1/auth/me", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const oauthAccounts = await deps.db<OAuthAccountRow[]>`
      SELECT
        id,
        provider,
        email,
        to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
      FROM public.oauth_accounts
      WHERE user_id = ${auth.user.id}::uuid
      ORDER BY created_at ASC
    `;
    return c.json({
      user: auth.user,
      session: auth.session,
      oauth_accounts: oauthAccounts,
    });
  });

  registerAccountSecurityRoutes(app, deps, {
    prefix: "/api/v1",
    audience: "client",
    requireAuth: requireClient,
  });

  registerOAuthRoutes(app, deps);
}
