import { randomInt } from "node:crypto";
import { Hono } from "hono";
import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { GatewayError } from "@gateway/contracts";
import { defaultBillingAccountId, hashPassword, recordAuditLog, sha256Hex } from "../auth.ts";
import { organizations, orgMembers, sessions, users } from "../db/schema.ts";
import { queueVerificationMail } from "../mail.ts";
import {
  getClientIp,
  parseJsonBody,
  requireClientAuth,
  type ConsoleDeps,
  type ConsoleEnv,
} from "./shared.ts";

const emailCodeRequestSchema = z.strictObject({
  email: z.email().max(200),
  turnstile_token: z.string().max(4096).optional(),
});

const passwordResetConfirmSchema = z.strictObject({
  email: z.email().max(200),
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/),
  new_password: z.string().min(8).max(128),
});

const setPasswordSchema = z.strictObject({
  new_password: z.string().min(8).max(128),
});

export async function verifyTurnstileIfRequired(
  deps: ConsoleDeps,
  action: "login" | "register" | "password_reset",
  token: string | undefined,
  clientIp: string | null,
): Promise<void> {
  const turnstile = await deps.settings.get("auth/turnstile");
  if (!turnstile.enabled) return;
  const required =
    (action === "login" && turnstile.config.protect_login) ||
    (action === "register" && turnstile.config.protect_register) ||
    (action === "password_reset" && turnstile.config.protect_password_reset);
  if (!required) return;
  const secret = turnstile.secrets.secret_key;
  if (!secret) return;
  if (!token || !token.trim()) {
    throw new GatewayError(400, "turnstile_required", "Human verification token is required");
  }
  const form = new URLSearchParams({
    secret,
    response: token.trim(),
    ...(clientIp ? { remoteip: clientIp } : {}),
  });
  const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: form.toString(),
    signal: AbortSignal.timeout(8_000),
  }).catch(() => null);
  if (!res || !res.ok) {
    throw new GatewayError(
      503,
      "turnstile_unavailable",
      "Human verification service is unavailable",
    );
  }
  const body = (await res.json()) as { success?: boolean };
  if (!body.success) {
    throw new GatewayError(400, "turnstile_failed", "Human verification failed");
  }
}

export async function consumeEmailVerificationCode(
  tx: {
    execute: (typeof import("drizzle-orm"))["sql"] extends never
      ? never
      : ConsoleDeps["orm"]["execute"];
  },
  email: string,
  purpose: "REGISTER" | "PASSWORD_RESET",
  code: string,
): Promise<void> {
  const rows = (await tx.execute(sql`
    SELECT id, code_hash, attempts, max_attempts
    FROM public.console_email_verifications
    WHERE lower(email) = ${email}
      AND purpose = ${purpose}
      AND consumed_at IS NULL
      AND expires_at > clock_timestamp()
    ORDER BY created_at DESC
    LIMIT 1
    FOR UPDATE
  `)) as Array<{ id: string; code_hash: string; attempts: number; max_attempts: number }>;
  const latest = rows[0];
  if (!latest || latest.attempts >= latest.max_attempts) {
    throw new GatewayError(
      400,
      "invalid_verification_code",
      "Verification code is invalid or expired",
    );
  }
  if (sha256Hex(code.trim()) !== latest.code_hash) {
    await tx.execute(sql`
      UPDATE public.console_email_verifications
      SET attempts = attempts + 1
      WHERE id = ${latest.id}
    `);
    throw new GatewayError(
      400,
      "invalid_verification_code",
      "Verification code is invalid or expired",
    );
  }
  await tx.execute(sql`
    UPDATE public.console_email_verifications
    SET consumed_at = clock_timestamp()
    WHERE id = ${latest.id}
  `);
}

async function issueEmailVerificationCode(
  deps: ConsoleDeps,
  email: string,
  purpose: "REGISTER" | "PASSWORD_RESET",
): Promise<{ expiresAt: Date }> {
  const mail = await deps.settings.resolveRuntimeMail();
  if (!mail) {
    throw new GatewayError(503, "mail_unavailable", "Email delivery is not configured");
  }
  const [recent] = await deps.db<Array<{ id: string }>>`
    SELECT id FROM public.console_email_verifications
    WHERE lower(email) = ${email} AND purpose = ${purpose}
      AND created_at > clock_timestamp() - interval '60 seconds'
    LIMIT 1
  `;
  if (recent) {
    throw new GatewayError(
      429,
      "rate_limited",
      "Please wait 60 seconds before requesting another code",
    );
  }
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const verificationId = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + 10 * 60_000);
  await deps.db.begin(async (tx) => {
    await tx`
      INSERT INTO public.console_email_verifications (
        id, email, purpose, code_hash, expires_at
      )
      VALUES (
        ${verificationId}, ${email}, ${purpose}, ${sha256Hex(code)}, ${expiresAt}
      )
    `;
    await queueVerificationMail(tx, mail, {
      kind: purpose === "REGISTER" ? "EMAIL_VERIFICATION" : "PASSWORD_RESET",
      id: verificationId,
      email,
      code,
      expiresAt,
    });
  });
  return { expiresAt };
}

export function createClientSelfServiceAuthRoutes(deps: ConsoleDeps) {
  const app = new Hono<ConsoleEnv>();
  const auth = requireClientAuth(deps);

  app.post("/register/email-code", async (c) => {
    const body = await parseJsonBody(c, emailCodeRequestSchema);
    const email = body.email.trim().toLowerCase();
    const policy = await deps.settings.get("auth/policy");
    if (policy.config.public_registration_mode !== "email_verified") {
      throw new GatewayError(
        403,
        "registration_mode_unsupported",
        "Email verification registration is not enabled",
      );
    }
    await verifyTurnstileIfRequired(deps, "register", body.turnstile_token, getClientIp(deps, c));
    const [existing] = await deps.orm
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, email))
      .limit(1);
    if (existing) {
      throw new GatewayError(409, "email_exists", "An account with this email already exists");
    }
    const { expiresAt } = await issueEmailVerificationCode(deps, email, "REGISTER");
    return c.json({ ok: true, expires_at: expiresAt.toISOString() }, 202);
  });

  app.post("/password-reset/request", async (c) => {
    const body = await parseJsonBody(c, emailCodeRequestSchema);
    const email = body.email.trim().toLowerCase();
    const policy = await deps.settings.get("auth/policy");
    if (!policy.config.password_reset_enabled) {
      throw new GatewayError(403, "password_reset_disabled", "Password reset is disabled");
    }
    await verifyTurnstileIfRequired(
      deps,
      "password_reset",
      body.turnstile_token,
      getClientIp(deps, c),
    );
    const [account] = await deps.orm
      .select({ id: users.id, status: users.status, isPlatformAdmin: users.isPlatformAdmin })
      .from(users)
      .where(eq(users.email, email))
      .limit(1);
    if (account && account.status === "ACTIVE" && !account.isPlatformAdmin) {
      await issueEmailVerificationCode(deps, email, "PASSWORD_RESET");
    }
    return c.json({ ok: true }, 202);
  });

  app.post("/password-reset/confirm", async (c) => {
    const body = await parseJsonBody(c, passwordResetConfirmSchema);
    const email = body.email.trim().toLowerCase();
    const policy = await deps.settings.get("auth/policy");
    if (!policy.config.password_reset_enabled) {
      throw new GatewayError(403, "password_reset_disabled", "Password reset is disabled");
    }
    const nextHash = await deps.loginLimiter.runPasswordWork(() => hashPassword(body.new_password));
    const userId = await deps.orm.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(88421009, hashtext(${email}))`);
      await consumeEmailVerificationCode(tx, email, "PASSWORD_RESET", body.code);
      const [updated] = await tx
        .update(users)
        .set({ passwordHash: nextHash, passwordSet: true, updatedAt: sql`now()` })
        .where(
          and(eq(users.email, email), eq(users.status, "ACTIVE"), eq(users.isPlatformAdmin, false)),
        )
        .returning({ id: users.id });
      if (!updated) {
        throw new GatewayError(400, "invalid_verification_code", "Account cannot be reset");
      }
      await tx
        .update(sessions)
        .set({ revokedAt: sql`now()` })
        .where(
          and(
            eq(sessions.userId, updated.id),
            eq(sessions.scope, "CLIENT"),
            isNull(sessions.revokedAt),
          ),
        );
      return updated.id;
    });
    await recordAuditLog(deps.orm, {
      actor: { id: userId, email },
      action: "auth.password_reset",
      targetType: "user",
      targetId: userId,
    });
    return c.json({ ok: true });
  });

  app.get("/me", auth, async (c) => {
    const user = c.get("user");
    const [memberships, oauthIdentities] = await Promise.all([
      deps.orm
        .select({
          org_id: organizations.id,
          slug: organizations.slug,
          name: organizations.name,
          kind: organizations.kind,
          status: organizations.status,
          role: orgMembers.role,
          member_id: orgMembers.scopeId,
          default_billing_account_id: defaultBillingAccountId,
          billing_currency: sql<string | null>`(
            SELECT currency FROM public.billing_accounts
            WHERE org_id = ${orgMembers.orgId}
            ORDER BY created_at ASC, id ASC LIMIT 1
          )`,
          enterprise_managed: sql<boolean>`EXISTS (
            SELECT 1 FROM public.billing_accounts WHERE org_id = ${orgMembers.orgId} AND enterprise_managed
          )`,
        })
        .from(orgMembers)
        .innerJoin(organizations, eq(organizations.id, orgMembers.orgId))
        .where(
          and(
            eq(orgMembers.userId, user.id),
            sql`(
              NOT EXISTS (SELECT 1 FROM public.billing_accounts WHERE org_id = ${orgMembers.orgId} AND enterprise_managed)
              OR (${orgMembers.enterpriseSynced} AND NOT ${orgMembers.enterpriseRemovalPending})
            )`,
          ),
        ),
      deps.db<
        Array<{
          provider: string;
          provider_email: string | null;
          provider_username: string | null;
          avatar_url: string | null;
          created_at: Date;
        }>
      >`
        SELECT provider, provider_email, provider_username, avatar_url, created_at
        FROM public.user_oauth_identities
        WHERE user_id = ${user.id}
        ORDER BY created_at ASC
      `,
    ]);
    return c.json({
      user: {
        id: user.id,
        email: user.email,
        username: user.username ?? null,
        display_name: user.displayName,
        has_password: user.passwordSet ?? true,
        is_platform_admin: false,
        oauth_identities: oauthIdentities,
      },
      organizations: memberships,
    });
  });

  app.post("/set-password", auth, async (c) => {
    const user = c.get("user");
    const body = await parseJsonBody(c, setPasswordSchema);
    const nextHash = await deps.loginLimiter.runPasswordWork(() => hashPassword(body.new_password));
    await deps.orm.transaction(async (tx) => {
      const [current] = await tx
        .select({ id: users.id, passwordSet: users.passwordSet })
        .from(users)
        .where(eq(users.id, user.id))
        .for("update");
      if (!current) throw new GatewayError(404, "not_found", "User not found");
      if (current.passwordSet) {
        throw new GatewayError(
          409,
          "password_already_set",
          "Use change-password to update an existing password",
        );
      }
      await tx
        .update(users)
        .set({ passwordHash: nextHash, passwordSet: true, updatedAt: sql`now()` })
        .where(eq(users.id, user.id));
    });
    await recordAuditLog(deps.orm, {
      actor: user,
      action: "auth.set_password",
      targetType: "user",
      targetId: user.id,
    });
    return c.json({ ok: true });
  });

  return app;
}
