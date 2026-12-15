import { Hono, type Handler, type MiddlewareHandler } from "hono";
import { and, eq, isNull, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import { GatewayError } from "@gateway/contracts";
import { createClientOAuthRoutes } from "./auth-oauth.ts";
import {
  consumeEmailVerificationCode,
  createClientSelfServiceAuthRoutes,
  verifyTurnstileIfRequired,
} from "./auth-self-service.ts";
import { completePendingEnterpriseOpenings } from "./enterprise-applications.ts";
import {
  assertAccountCanUseScope,
  burnDummyPasswordVerify,
  constantTimeEquals,
  generateOpaqueToken,
  hashPassword,
  issueRegistrationToken,
  recordAuditLog,
  sha256Hex,
  verifyPassword,
  verifyRegistrationToken,
} from "../auth.ts";
import {
  organizations,
  orgMembers,
  billingAccounts,
  sessions,
  users,
  type SessionScope,
} from "../db/schema.ts";
import {
  getClientIp,
  parseJsonBody,
  requireClientAuth,
  requirePlatformAdmin,
  type ConsoleDeps,
  type ConsoleEnv,
} from "./shared.ts";

const enrollmentFields = {
  email: z.email().max(200),
  password: z.string().min(8).max(128),
  display_name: z.string().trim().min(1).max(120),
};
const registerSchema = z.strictObject({
  ...enrollmentFields,
  username: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9_.-]{3,64}$/)
    .optional(),
  email_code: z
    .string()
    .trim()
    .regex(/^\d{6}$/)
    .optional(),
  turnstile_token: z.string().max(4096).optional(),
  registration_token: z.string().max(128).optional(),
});
const activationToken = z.string().min(24).max(128);
const activationPreviewSchema = z.strictObject({ invitation_token: activationToken });
const activationSchema = z.strictObject({
  ...enrollmentFields,
  invitation_token: activationToken,
  confirm_enterprise_owner: z.boolean().optional(),
});

const registrationTokenSchema = z.object({ email: z.email().max(200) }).strict();

const bootstrapAdminSchema = z
  .object({
    email: z.email().max(200),
    password: z.string().min(8).max(128),
    display_name: z.string().trim().min(1).max(120),
    bootstrap_token: z.string().min(1).max(256).optional(),
  })
  .strict();

const loginSchema = z
  .object({
    email: z.string().trim().min(1).max(200),
    password: z.string().min(1).max(128),
    turnstile_token: z.string().max(4096).optional(),
  })
  .strict();

const refreshSchema = z
  .object({
    refresh_token: z.string().min(16).max(256),
  })
  .strict();

const changePasswordSchema = z
  .object({
    current_password: z.string().min(1).max(128),
    new_password: z.string().min(8).max(128),
  })
  .strict();

async function issueSessionInTx(
  deps: ConsoleDeps,
  tx: Pick<typeof deps.orm, "insert">,
  userId: string,
  scope: SessionScope,
  userAgent: string | null,
  ipAddress: string | null,
) {
  const now = Date.now();
  const accessToken = generateOpaqueToken(scope === "ADMIN" ? "stg_adm_" : "stg_sess_");
  const refreshToken = generateOpaqueToken(scope === "ADMIN" ? "stg_aref_" : "stg_ref_");
  const expiresAt = new Date(now + deps.config.sessionTtlMs);
  const refreshExpiresAt = new Date(now + deps.config.refreshTtlMs);
  const id = crypto.randomUUID();
  await tx.insert(sessions).values({
    id,
    userId,
    scope,
    tokenHash: sha256Hex(accessToken),
    refreshTokenHash: sha256Hex(refreshToken),
    expiresAt,
    refreshExpiresAt,
    userAgent,
    ipAddress,
  });
  return {
    session_id: id,
    access_token: accessToken,
    refresh_token: refreshToken,
    expires_at: expiresAt.toISOString(),
    refresh_expires_at: refreshExpiresAt.toISOString(),
  };
}

async function rotateSession(
  deps: ConsoleDeps,
  refreshToken: string,
  expectedScope: SessionScope,
  userAgent: string | null,
  ip: string | null,
) {
  const refreshHash = sha256Hex(refreshToken);
  return deps.orm.transaction(async (tx) => {
    const [candidate] = await tx
      .select({ userId: sessions.userId })
      .from(sessions)
      .where(
        and(
          eq(sessions.refreshTokenHash, refreshHash),
          eq(sessions.scope, expectedScope),
          isNull(sessions.revokedAt),
          sql`${sessions.refreshExpiresAt} > now()`,
        ),
      );
    if (!candidate)
      throw new GatewayError(401, "invalid_refresh_token", "Invalid or expired refresh token");
    const [user] = await tx
      .select()
      .from(users)
      .where(eq(users.id, candidate.userId))
      .for("update");
    if (!user)
      throw new GatewayError(401, "invalid_refresh_token", "Invalid or expired refresh token");
    const claimed = await tx
      .update(sessions)
      .set({ revokedAt: sql`now()` })
      .where(
        and(
          eq(sessions.refreshTokenHash, refreshHash),
          eq(sessions.scope, expectedScope),
          isNull(sessions.revokedAt),
          sql`${sessions.refreshExpiresAt} > now()`,
        ),
      )
      .returning({ id: sessions.id, userId: sessions.userId });
    const row = claimed[0];
    if (!row) {
      throw new GatewayError(401, "invalid_refresh_token", "Invalid or expired refresh token");
    }
    assertAccountCanUseScope(user, expectedScope);
    const next = await issueSessionInTx(deps, tx, user.id, expectedScope, userAgent, ip);
    return { user, next };
  });
}

async function changeUserPassword(
  deps: ConsoleDeps,
  user: ConsoleEnv["Variables"]["user"],
  currentPassword: string,
  newPassword: string,
  action: string,
): Promise<void> {
  const [row] = await deps.orm.select().from(users).where(eq(users.id, user.id)).limit(1);
  const currentHash = row?.passwordHash;
  if (
    !currentHash ||
    !(await deps.loginLimiter.runPasswordWork(() => verifyPassword(currentPassword, currentHash)))
  ) {
    throw new GatewayError(400, "invalid_password", "Current password is incorrect");
  }
  const nextHash = await deps.loginLimiter.runPasswordWork(() => hashPassword(newPassword));
  await deps.orm.transaction(async (tx) => {
    const [changed] = await tx
      .update(users)
      .set({ passwordHash: nextHash, updatedAt: sql`now()` })
      .where(
        and(
          eq(users.id, user.id),
          eq(users.passwordHash, currentHash),
          eq(users.status, "ACTIVE"),
          eq(users.isPlatformAdmin, user.sessionScope === "ADMIN"),
        ),
      )
      .returning({ id: users.id });
    if (!changed) throw new GatewayError(400, "invalid_password", "Current password is incorrect");
    const [activeSession] = await tx
      .select({ id: sessions.id })
      .from(sessions)
      .where(
        and(
          eq(sessions.id, user.sessionId),
          isNull(sessions.revokedAt),
          sql`${sessions.expiresAt} > now()`,
        ),
      )
      .for("update");
    if (!activeSession) throw new GatewayError(401, "unauthorized", "Invalid or expired session");
    await tx
      .update(sessions)
      .set({ revokedAt: sql`now()` })
      .where(
        and(
          eq(sessions.userId, user.id),
          eq(sessions.scope, user.sessionScope),
          ne(sessions.id, user.sessionId),
          isNull(sessions.revokedAt),
        ),
      );
  });
  await recordAuditLog(deps.orm, {
    actor: user,
    action,
    targetType: "user",
    targetId: user.id,
  });
}

async function loginWithPassword(
  deps: ConsoleDeps,
  scope: SessionScope,
  identifier: string,
  password: string,
  userAgent: string | null,
  ip: string | null,
) {
  const prefix = scope === "ADMIN" ? "admin-" : "";
  const identifierKey = `${prefix}email:${identifier}`;
  const ipKey = ip ? `${prefix}ip:${ip}` : null;
  const keys = ipKey ? [identifierKey, ipKey] : [identifierKey];
  const user = await deps.loginLimiter.verifyAttempt(keys, async () => {
    const [account] = await deps.orm
      .select()
      .from(users)
      .where(or(eq(users.email, identifier), sql`lower(${users.username}) = ${identifier}`))
      .orderBy(sql`(${users.email} = ${identifier}) DESC`)
      .limit(1);
    if (!account?.passwordHash || !account.passwordSet) {
      await burnDummyPasswordVerify(password);
      return undefined;
    }
    const accountKey = `${prefix}user:${account.id}`;
    deps.loginLimiter.check(accountKey);
    if (!(await verifyPassword(password, account.passwordHash))) {
      deps.loginLimiter.recordFailure(accountKey);
      return undefined;
    }
    return { id: account.id, passwordHash: account.passwordHash, accountKey };
  });
  if (!user) {
    throw new GatewayError(401, "invalid_credentials", "Invalid email, username, or password");
  }
  const result = await deps.orm.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(users)
      .where(and(eq(users.id, user.id), eq(users.passwordHash, user.passwordHash)))
      .for("update");
    if (!current) {
      throw new GatewayError(401, "invalid_credentials", "Invalid email, username, or password");
    }
    assertAccountCanUseScope(current, scope);
    const session = await issueSessionInTx(deps, tx, user.id, scope, userAgent, ip);
    return {
      user: {
        id: current.id,
        email: current.email,
        username: current.username,
        display_name: current.displayName,
        has_password: current.passwordSet,
        is_platform_admin: current.isPlatformAdmin,
      },
      ...session,
    };
  });
  deps.loginLimiter.reset(identifierKey);
  deps.loginLimiter.reset(user.accountKey);
  return result;
}

function registerSessionRoutes(
  app: Hono<ConsoleEnv>,
  deps: ConsoleDeps,
  scope: "CLIENT" | "ADMIN",
  guard: MiddlewareHandler<ConsoleEnv>,
  changePasswordAction: string,
) {
  app.post("/login", async (c) => {
    const body = await parseJsonBody(c, loginSchema);
    const clientIp = getClientIp(deps, c);
    if (scope === "CLIENT") {
      const policy = await deps.settings.get("auth/policy");
      if (!policy.config.password_login_enabled) {
        throw new GatewayError(403, "password_login_disabled", "Password sign-in is disabled");
      }
      await verifyTurnstileIfRequired(deps, "login", body.turnstile_token, clientIp);
    }
    return c.json(
      await loginWithPassword(
        deps,
        scope,
        body.email.trim().toLowerCase(),
        body.password,
        c.req.header("user-agent") ?? null,
        clientIp,
      ),
    );
  });

  app.post("/refresh", async (c) => {
    const body = await parseJsonBody(c, refreshSchema);
    const rotated = await rotateSession(
      deps,
      body.refresh_token,
      scope,
      c.req.header("user-agent") ?? null,
      getClientIp(deps, c),
    );
    return c.json({
      user: {
        id: rotated.user.id,
        email: rotated.user.email,
        username: rotated.user.username,
        display_name: rotated.user.displayName,
        has_password: rotated.user.passwordSet,
        is_platform_admin: scope === "ADMIN",
      },
      ...rotated.next,
    });
  });

  app.post("/logout", guard, async (c) => {
    const user = c.get("user");
    await deps.orm
      .update(sessions)
      .set({ revokedAt: sql`now()` })
      .where(and(eq(sessions.id, user.sessionId), eq(sessions.scope, scope)));
    return c.json({ ok: true });
  });

  app.post("/change-password", guard, async (c) => {
    const user = c.get("user");
    const body = await parseJsonBody(c, changePasswordSchema);
    await changeUserPassword(
      deps,
      user,
      body.current_password,
      body.new_password,
      changePasswordAction,
    );
    return c.json({ ok: true });
  });
}

export function createClientAuthRoutes(deps: ConsoleDeps) {
  const app = new Hono<ConsoleEnv>();
  const auth = requireClientAuth(deps);

  const register =
    (activation: boolean): Handler<ConsoleEnv> =>
    async (c) => {
      const body = activation
        ? await parseJsonBody(c, activationSchema)
        : await parseJsonBody(c, registerSchema);
      const email = body.email.trim().toLowerCase();
      const secret = deps.config.registrationSigningSecret;
      const inviteHash = "invitation_token" in body ? sha256Hex(body.invitation_token) : undefined;
      const rateKey = `registration:${getClientIp(deps, c) ?? "unknown"}`;
      if (inviteHash) deps.loginLimiter.check(rateKey);
      const [invitation] = inviteHash
        ? await deps.db<{ id: string; kind: "ACCOUNT" | "ENTERPRISE_OWNER" }[]>`
      SELECT id, kind FROM public.console_user_invitations WHERE token_hash = ${inviteHash} AND email = ${email}
        AND expires_at > clock_timestamp() AND used_at IS NULL AND revoked_at IS NULL
    `
        : [];
      const registrationApproved =
        secret &&
        "registration_token" in body &&
        body.registration_token &&
        verifyRegistrationToken(email, body.registration_token, secret);
      const authPolicy = !inviteHash ? await deps.settings.get("auth/policy") : null;
      const mode = authPolicy?.config.public_registration_mode ?? "invite_only";
      const publicOpen = !inviteHash && mode === "open";
      const publicEmailVerified = !inviteHash && mode === "email_verified";
      const emailCode = "email_code" in body ? body.email_code : undefined;
      if (!inviteHash && !registrationApproved) {
        if (publicOpen || publicEmailVerified) {
          await verifyTurnstileIfRequired(
            deps,
            "register",
            "turnstile_token" in body ? body.turnstile_token : undefined,
            getClientIp(deps, c),
          );
        }
        if (publicEmailVerified && !emailCode) {
          throw new GatewayError(
            400,
            "verification_code_required",
            "Email verification code is required",
          );
        }
      }
      if (
        (inviteHash ? !invitation : !registrationApproved && !publicOpen && !publicEmailVerified) ||
        email === deps.config.bootstrapAdminEmail
      ) {
        deps.loginLimiter.check(rateKey);
        deps.loginLimiter.recordFailure(rateKey);
        throw new GatewayError(
          403,
          "registration_not_authorized",
          "Registration requires approval",
        );
      }
      if (
        invitation?.kind === "ENTERPRISE_OWNER" &&
        !("confirm_enterprise_owner" in body && body.confirm_enterprise_owner)
      ) {
        throw new GatewayError(
          400,
          "ownership_confirmation_required",
          "Confirm enterprise ownership to activate",
        );
      }
      const [current] = await deps.orm
        .select({ status: users.status })
        .from(users)
        .where(eq(users.email, email))
        .limit(1);
      if (current && (!invitation || current.status !== "PENDING_ACTIVATION"))
        throw new GatewayError(409, "email_exists", "An account with this email already exists");
      const orgId = crypto.randomUUID();
      const billingAccountId = crypto.randomUUID();
      const passwordHash = await deps.loginLimiter.runPasswordWork(() =>
        hashPassword(body.password),
      );

      const { session, userId } = await deps.orm.transaction(async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(88421009, hashtext(${email}))`);
        if (publicEmailVerified && !registrationApproved && emailCode) {
          await consumeEmailVerificationCode(tx, email, "REGISTER", emailCode);
        }
        if (!invitation) {
          const [pending] = await tx.execute(sql`
            SELECT 1 FROM public.console_user_invitations WHERE email = ${email}
              AND used_at IS NULL AND revoked_at IS NULL AND expires_at > statement_timestamp()
          `);
          if (pending) {
            throw new GatewayError(
              409,
              "activation_required",
              "Activate the account using its invitation",
            );
          }
        }
        const [existing] = await tx
          .select({ id: users.id, status: users.status })
          .from(users)
          .where(eq(users.email, email))
          .for("update");
        if (existing && (!invitation || existing.status !== "PENDING_ACTIVATION")) {
          throw new GatewayError(409, "email_exists", "An account with this email already exists");
        }
        const userId = existing?.id ?? crypto.randomUUID();
        if (existing) {
          await tx
            .update(users)
            .set({
              passwordHash,
              displayName: body.display_name,
              status: "ACTIVE",
              updatedAt: sql`now()`,
            })
            .where(eq(users.id, userId));
        } else {
          const requestedUsername = "username" in body ? body.username?.trim() || null : null;
          const [inserted] = await tx
            .insert(users)
            .values({
              id: userId,
              email,
              username: requestedUsername,
              passwordHash,
              passwordSet: true,
              displayName: body.display_name,
              isPlatformAdmin: false,
              status: "ACTIVE",
            })
            .onConflictDoNothing({ target: users.email })
            .returning({ id: users.id });
          if (!inserted)
            throw new GatewayError(
              409,
              "email_exists",
              "An account with this email already exists",
            );
        }
        if (invitation) {
          const consumed = await tx.execute(sql`
          UPDATE public.console_user_invitations SET used_at = clock_timestamp(), user_id = ${userId}
          WHERE id = ${invitation.id} AND token_hash = ${inviteHash} AND email = ${email}
            AND expires_at > clock_timestamp() AND used_at IS NULL AND revoked_at IS NULL RETURNING id
        `);
          if (!consumed.length)
            throw new GatewayError(
              403,
              "registration_not_authorized",
              "Invitation no longer active",
            );
        }
        await tx.insert(organizations).values({
          id: orgId,
          slug: `personal-${userId.replaceAll("-", "").slice(0, 16)}`,
          name: `${body.display_name}'s Workspace`,
          kind: "PERSONAL",
          ownerUserId: userId,
          status: "ACTIVE",
        });
        await tx.insert(orgMembers).values({
          orgId,
          userId,
          role: "OWNER",
        });
        await tx.insert(billingAccounts).values({
          id: billingAccountId,
          orgId,
          gatewayBillingAccountId: billingAccountId,
          name: body.display_name,
          currency: deps.config.selfServiceBillingUnit,
          gatewaySynced: false,
          syncStatus: "PENDING",
        });
        const session = await issueSessionInTx(
          deps,
          tx,
          userId,
          "CLIENT",
          c.req.header("user-agent") ?? null,
          getClientIp(deps, c),
        );
        return { session, userId };
      });

      if (invitation)
        await completePendingEnterpriseOpenings(deps, invitation.id).catch(() => undefined);

      await recordAuditLog(deps.orm, {
        actor: { id: userId, email },
        orgId,
        action: "auth.register",
        targetType: "user",
        targetId: userId,
      });

      return c.json(
        {
          user: {
            id: userId,
            email,
            username: "username" in body ? body.username?.trim() || null : null,
            display_name: body.display_name,
            has_password: true,
            is_platform_admin: false,
          },
          default_org_id: orgId,
          default_billing_account_id: billingAccountId,
          ...session,
        },
        201,
      );
    };
  app.post("/register", register(false));
  app.post("/user-invitations/accept", register(true));
  app.post("/user-invitations/preview", async (c) => {
    const body = await parseJsonBody(c, activationPreviewSchema);
    const [invitation] = await deps.db`
      SELECT i.kind, i.email, i.display_name, i.expires_at,
             p.id AS opening_id, p.name AS enterprise_name, p.currency AS enterprise_currency
      FROM public.console_user_invitations i
      LEFT JOIN public.pending_enterprise_openings p ON p.id = i.id
      WHERE i.token_hash = ${sha256Hex(body.invitation_token)} AND i.used_at IS NULL
        AND i.revoked_at IS NULL AND i.expires_at > statement_timestamp()
    `;
    if (!invitation)
      throw new GatewayError(404, "not_found", "Activation invitation is unavailable");
    return c.json({
      kind: invitation.kind,
      email: invitation.email,
      display_name: invitation.display_name,
      expires_at: invitation.expires_at,
      enterprise_name: invitation.enterprise_name ?? null,
      enterprise_opening: invitation.opening_id
        ? {
            id: invitation.opening_id,
            name: invitation.enterprise_name,
            billing_currency: invitation.enterprise_currency,
          }
        : null,
    });
  });

  app.route("/", createClientSelfServiceAuthRoutes(deps));
  app.route("/oauth", createClientOAuthRoutes(deps));
  registerSessionRoutes(app, deps, "CLIENT", auth, "auth.change_password");

  return app;
}

export function createAdminAuthRoutes(deps: ConsoleDeps) {
  const app = new Hono<ConsoleEnv>();
  const adminOnly = requirePlatformAdmin(deps);

  app.post("/registration-token", adminOnly, async (c) => {
    const body = await parseJsonBody(c, registrationTokenSchema);
    const email = body.email.trim().toLowerCase();
    const secret = deps.config.registrationSigningSecret;
    if (!secret || email === deps.config.bootstrapAdminEmail) {
      throw new GatewayError(403, "registration_not_authorized", "Registration is unavailable");
    }
    await recordAuditLog(deps.orm, {
      actor: c.get("user"),
      action: "admin.auth.registration_token",
      targetType: "registration_email",
      targetId: sha256Hex(email),
      metadata: { email },
    });
    return c.json(issueRegistrationToken(email, secret), 201, { "cache-control": "no-store" });
  });

  app.post("/bootstrap", async (c) => {
    const body = await parseJsonBody(c, bootstrapAdminSchema);
    const email = body.email.trim().toLowerCase();
    const ip = getClientIp(deps, c);
    const bootstrapKey = `admin-bootstrap:${ip ?? "local"}`;
    deps.loginLimiter.check(bootstrapKey);

    if (!deps.config.bootstrapAdminEmail || !deps.config.bootstrapAdminToken) {
      throw new GatewayError(403, "forbidden", "Bootstrap administrator is not configured");
    }
    if (
      email !== deps.config.bootstrapAdminEmail ||
      !body.bootstrap_token ||
      !constantTimeEquals(body.bootstrap_token, deps.config.bootstrapAdminToken)
    ) {
      deps.loginLimiter.recordFailure(bootstrapKey);
      throw new GatewayError(403, "forbidden", "Invalid bootstrap administrator credentials");
    }
    deps.loginLimiter.reset(bootstrapKey);

    const userId = crypto.randomUUID();
    const passwordHash = await deps.loginLimiter.runPasswordWork(() => hashPassword(body.password));

    const session = await deps.orm.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(88421001)`);
      const existingAdmins = await tx
        .select({ id: users.id })
        .from(users)
        .where(eq(users.isPlatformAdmin, true))
        .for("update");
      if (existingAdmins.length > 0) {
        throw new GatewayError(
          409,
          "admin_already_bootstrapped",
          "Platform administrator already exists",
        );
      }
      const existingEmail = await tx
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, email))
        .limit(1);
      if (existingEmail.length > 0) {
        throw new GatewayError(409, "email_exists", "An account with this email already exists");
      }
      await tx.insert(users).values({
        id: userId,
        email,
        passwordHash,
        displayName: body.display_name,
        isPlatformAdmin: true,
        status: "ACTIVE",
      });
      return issueSessionInTx(deps, tx, userId, "ADMIN", c.req.header("user-agent") ?? null, ip);
    });

    await recordAuditLog(deps.orm, {
      actor: { id: userId, email },
      action: "admin.auth.bootstrap",
      targetType: "user",
      targetId: userId,
    });

    return c.json(
      {
        user: {
          id: userId,
          email,
          display_name: body.display_name,
          is_platform_admin: true,
        },
        ...session,
      },
      201,
    );
  });

  app.get("/me", adminOnly, (c) => {
    const user = c.get("user");
    return c.json({
      user: {
        id: user.id,
        email: user.email,
        display_name: user.displayName,
        is_platform_admin: true,
      },
    });
  });

  registerSessionRoutes(app, deps, "ADMIN", adminOnly, "admin.auth.change_password");

  return app;
}
