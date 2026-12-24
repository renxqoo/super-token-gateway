import {
  emailLoginInputSchema,
  emailRegisterInputSchema,
  GatewayError,
  type AuthUserView,
  type OrganizationView,
} from "@gateway/contracts";
import type { OAuthProvider, UserRole } from "@gateway/db";
import type { Hono } from "hono";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import {
  extractPgCode,
  getClientIp,
  parseJsonBody,
  RateLimitExceededError,
  requireUuid,
  TS_ISO_FMT,
  writeAuditLog,
} from "../http.ts";
import { registerOAuthRoutes } from "../oauth.ts";
import {
  createOrgWithWalletInTx,
  defaultPersonalOrgName,
  maybeApplySignupBonus,
  readDefaultSettlementCurrency,
  resolveReferralOrgId,
} from "../org-provisioning.ts";
import { registerAccountSecurityRoutes } from "./auth-account.ts";
import { registerClientPasswordResetRoutes } from "./client-password-reset.ts";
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
    const ip = getClientIp(c);
    const decision = await deps.authRateLimiter.checkAndConsumeAttempt({
      scope: "client",
      ip: ip ?? "unknown",
      email: `register:${input.email}`,
    });
    if (!decision.allowed) {
      throw new RateLimitExceededError(
        "Too many registration attempts; please try again later",
        decision.retryAfterSec,
      );
    }
    const userAgent = c.req.header("user-agent")?.slice(0, 512) ?? null;

    const [existing] = await deps.db<{ id: string }[]>`
      SELECT id FROM public.users WHERE email = ${input.email}
    `;
    if (existing) {
      throw new GatewayError(409, "email_already_registered", "Email is already registered");
    }
    const referredByOrgId = input.referral_code
      ? await resolveReferralOrgId(deps.db, input.referral_code)
      : null;
    if (input.referral_code && !referredByOrgId) {
      throw new GatewayError(400, "invalid_referral_code", "Referral code is invalid");
    }

    const passwordHash = await hashPassword(input.password);

    const result = await deps.db.begin("isolation level read committed", async (tx) => {
      const currency = input.settlement_currency ?? (await readDefaultSettlementCurrency(tx));
      let userRow: UserAuthRow | undefined;
      try {
        [userRow] = await tx<UserAuthRow[]>`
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
      } catch (error) {
        if (extractPgCode(error) === "23505") {
          throw new GatewayError(409, "email_already_registered", "Email is already registered");
        }
        throw error;
      }
      const createdOrg = await createOrgWithWalletInTx(tx, {
        ownerUserId: userRow!.id,
        name: defaultPersonalOrgName(input.name),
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
          allow_member_key_creation,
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
    const ip = getClientIp(c);
    const rateLimitIp = ip ?? "unknown";
    const decision = await deps.authRateLimiter.checkAndConsumeAttempt({
      scope: "client",
      ip: rateLimitIp,
      email: input.email,
    });
    if (!decision.allowed) {
      throw new RateLimitExceededError(
        "Too many login attempts; please try again later",
        decision.retryAfterSec,
      );
    }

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
      await deps.authRateLimiter.recordFailure({
        scope: "client",
        ip: rateLimitIp,
        email: input.email,
      });
      throw new GatewayError(401, "invalid_credentials", "Invalid email or password");
    }
    if (row.disabled) {
      await deps.authRateLimiter.recordFailure({
        scope: "client",
        ip: rateLimitIp,
        email: input.email,
      });
      throw new GatewayError(403, "account_disabled", "User account is disabled");
    }
    await deps.authRateLimiter.recordSuccess({
      scope: "client",
      ip: rateLimitIp,
      email: input.email,
    });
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
      ip,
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
    const [[userPwd], oauthAccounts] = await Promise.all([
      deps.db<{ has_password: boolean }[]>`
        SELECT (password_hash IS NOT NULL) AS has_password
        FROM public.users
        WHERE id = ${auth.user.id}::uuid
      `,
      deps.db<OAuthAccountRow[]>`
        SELECT
          id,
          provider,
          email,
          to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
        FROM public.oauth_accounts
        WHERE user_id = ${auth.user.id}::uuid
        ORDER BY created_at ASC
      `,
    ]);
    return c.json({
      user: auth.user,
      session: auth.session,
      has_password: Boolean(userPwd?.has_password),
      oauth_accounts: oauthAccounts,
      request_ip: getClientIp(c),
    });
  });

  app.delete("/api/v1/auth/oauth/:accountId", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const accountId = requireUuid(c.req.param("accountId"), "accountId");
    const ip = getClientIp(c);

    await deps.db.begin("isolation level read committed", async (tx) => {
      const [userRow] = await tx<{ id: string; password_hash: string | null }[]>`
        SELECT id, password_hash
        FROM public.users
        WHERE id = ${auth.user.id}::uuid
        FOR UPDATE
      `;
      if (!userRow) {
        throw new GatewayError(404, "user_not_found", "User not found");
      }
      const accounts = await tx<{ id: string; provider: OAuthProvider; email: string }[]>`
        SELECT id, provider, email
        FROM public.oauth_accounts
        WHERE user_id = ${auth.user.id}::uuid
        FOR UPDATE
      `;
      const target = accounts.find((item) => item.id === accountId);
      if (!target) {
        throw new GatewayError(404, "oauth_account_not_found", "OAuth account link not found");
      }
      if (userRow.password_hash === null && accounts.length <= 1) {
        throw new GatewayError(
          409,
          "cannot_unlink_last_login_method",
          "Set a password or link another OAuth provider before unlinking your last sign-in method",
        );
      }
      await tx`
        DELETE FROM public.oauth_accounts
        WHERE id = ${accountId}::uuid AND user_id = ${auth.user.id}::uuid
      `;
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        action: "oauth_account.unlink",
        targetType: "oauth_account",
        targetId: accountId,
        payload: { provider: target.provider, email: target.email },
        ip,
      });
    });

    return c.json({ unlinked: true, id: accountId });
  });

  registerClientPasswordResetRoutes(app, deps);

  registerAccountSecurityRoutes(app, deps, {
    prefix: "/api/v1",
    audience: "client",
    requireAuth: requireClient,
  });

  registerOAuthRoutes(app, deps);
}
