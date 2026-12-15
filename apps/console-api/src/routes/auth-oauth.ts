import { randomBytes } from "node:crypto";
import { Hono } from "hono";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { GatewayError } from "@gateway/contracts";
import {
  assertAccountCanUseScope,
  authenticateSession,
  generateOpaqueToken,
  hashPassword,
  recordAuditLog,
  sha256Hex,
} from "../auth.ts";
import { billingAccounts, organizations, orgMembers, sessions, users } from "../db/schema.ts";
import {
  generatePkcePair,
  isOAuthProviderId,
  type OAuthProviderId,
} from "../integrations/oauth-providers.ts";
import {
  getClientIp,
  parseJsonBody,
  requireClientAuth,
  type ConsoleDeps,
  type ConsoleEnv,
} from "./shared.ts";

const startSchema = z.strictObject({
  intent: z.enum(["login", "bind"]).default("login"),
  browser_binding: z.string().min(16).max(256),
  redirect_uri: z.url().max(512),
});

const callbackSchema = z.strictObject({
  state: z.string().min(16).max(256),
  code: z.string().min(1).max(2048),
  browser_binding: z.string().min(16).max(256),
});

function parseProvider(raw: string): OAuthProviderId {
  if (!isOAuthProviderId(raw)) {
    throw new GatewayError(404, "not_found", "Unsupported OAuth provider");
  }
  return raw;
}

export function createClientOAuthRoutes(deps: ConsoleDeps) {
  const app = new Hono<ConsoleEnv>();
  const auth = requireClientAuth(deps);

  app.get("/identities", auth, async (c) => {
    const user = c.get("user");
    const items = await deps.db<
      Array<{
        id: string;
        provider: string;
        provider_user_id: string;
        provider_email: string | null;
        provider_username: string | null;
        avatar_url: string | null;
        created_at: Date;
      }>
    >`
      SELECT id, provider, provider_user_id, provider_email, provider_username, avatar_url, created_at
      FROM public.user_oauth_identities
      WHERE user_id = ${user.id}
      ORDER BY created_at ASC
    `;
    return c.json({ items });
  });

  app.post("/:provider/start", async (c) => {
    const provider = parseProvider(c.req.param("provider"));
    const body = await parseJsonBody(c, startSchema);
    let userId: string | null = null;
    if (body.intent === "bind") {
      const authed = await authenticateSession(deps.orm, c.req.header("authorization"), "CLIENT");
      userId = authed.id;
    }
    const state = randomBytes(32).toString("base64url");
    const pkce = generatePkcePair();
    const nonce = provider === "google" ? randomBytes(16).toString("base64url") : null;
    const authorizeUrl = await deps.oauth.buildAuthorizeUrl({
      provider,
      state,
      codeChallenge: pkce.challenge,
      nonce: nonce ?? undefined,
      redirectUri: body.redirect_uri,
    });
    await deps.db`
      DELETE FROM public.oauth_login_states WHERE expires_at <= clock_timestamp()
    `;
    await deps.db`
      INSERT INTO public.oauth_login_states (
        state_hash, provider, intent, user_id, browser_binding_hash,
        code_verifier, nonce, redirect_uri, expires_at
      )
      VALUES (
        ${sha256Hex(state)}, ${provider}, ${body.intent}, ${userId},
        ${sha256Hex(body.browser_binding)}, ${pkce.verifier}, ${nonce},
        ${body.redirect_uri}, clock_timestamp() + interval '10 minutes'
      )
    `;
    return c.json({ authorize_url: authorizeUrl, state });
  });

  app.post("/:provider/callback", async (c) => {
    const provider = parseProvider(c.req.param("provider"));
    const body = await parseJsonBody(c, callbackSchema);
    const stateHash = sha256Hex(body.state);
    const bindingHash = sha256Hex(body.browser_binding);

    const [stateRow] = await deps.db<
      Array<{
        provider: string;
        intent: "login" | "bind";
        user_id: string | null;
        code_verifier: string;
        nonce: string | null;
        redirect_uri: string;
      }>
    >`
      UPDATE public.oauth_login_states
      SET consumed_at = clock_timestamp()
      WHERE state_hash = ${stateHash}
        AND provider = ${provider}
        AND browser_binding_hash = ${bindingHash}
        AND consumed_at IS NULL
        AND expires_at > clock_timestamp()
      RETURNING provider, intent, user_id, code_verifier, nonce, redirect_uri
    `;
    if (!stateRow) {
      throw new GatewayError(401, "oauth_state_invalid", "OAuth state is invalid or expired");
    }

    const identity = await deps.oauth.exchangeCode({
      provider,
      code: body.code,
      codeVerifier: stateRow.code_verifier,
      redirectUri: stateRow.redirect_uri,
      expectedNonce: stateRow.nonce,
    });

    if (stateRow.intent === "bind") {
      const authed = await authenticateSession(deps.orm, c.req.header("authorization"), "CLIENT");
      if (stateRow.user_id !== authed.id) {
        throw new GatewayError(403, "session_mismatch", "OAuth bind session mismatch");
      }
      const [existingOther] = await deps.db<Array<{ user_id: string }>>`
        SELECT user_id FROM public.user_oauth_identities
        WHERE provider = ${provider} AND provider_user_id = ${identity.providerUserId}
      `;
      if (existingOther && existingOther.user_id !== authed.id) {
        throw new GatewayError(
          409,
          "oauth_already_bound",
          "This third-party account is already bound to another user",
        );
      }
      await deps.db`
        INSERT INTO public.user_oauth_identities (
          id, user_id, provider, provider_user_id, provider_email, provider_username, avatar_url
        )
        VALUES (
          ${crypto.randomUUID()}, ${authed.id}, ${provider}, ${identity.providerUserId},
          ${identity.email}, ${identity.username}, ${identity.avatarUrl}
        )
        ON CONFLICT (user_id, provider) DO UPDATE SET
          provider_user_id = EXCLUDED.provider_user_id,
          provider_email = EXCLUDED.provider_email,
          provider_username = EXCLUDED.provider_username,
          avatar_url = EXCLUDED.avatar_url,
          updated_at = clock_timestamp()
      `;
      await recordAuditLog(deps.orm, {
        actor: authed,
        action: "auth.oauth_bind",
        targetType: "user",
        targetId: authed.id,
        metadata: { provider },
      });
      return c.json({ ok: true, bound: true, provider });
    }

    const [providerCfg, authPolicy] = await Promise.all([
      deps.oauth.loadConfig(provider),
      deps.settings.get("auth/policy"),
    ]);

    const userAgent = c.req.header("user-agent") ?? null;
    const ipAddress = getClientIp(deps, c);

    const loginResult = await deps.orm.transaction(async (tx) => {
      const linkedRows = await tx.execute(sql`
        SELECT user_id FROM public.user_oauth_identities
        WHERE provider = ${provider} AND provider_user_id = ${identity.providerUserId}
        LIMIT 1
      `);
      let userId = (linkedRows[0] as { user_id?: string } | undefined)?.user_id;
      let createdNew = false;
      let defaultOrgId: string | undefined;
      let defaultBillingAccountId: string | undefined;

      if (!userId) {
        if (!identity.email || !identity.emailVerified) {
          throw new GatewayError(
            403,
            "oauth_email_unverified",
            "A verified email address from the OAuth provider is required",
          );
        }
        await tx.execute(sql`SELECT pg_advisory_xact_lock(88421009, hashtext(${identity.email}))`);
        const [existingUser] = await tx
          .select()
          .from(users)
          .where(eq(users.email, identity.email))
          .for("update");
        if (existingUser) {
          if (existingUser.isPlatformAdmin) {
            throw new GatewayError(
              403,
              "admin_oauth_forbidden",
              "Platform admins cannot sign in with OAuth",
            );
          }
          if (!authPolicy.config.auto_link_verified_email) {
            throw new GatewayError(
              409,
              "oauth_account_link_required",
              "An account with this email already exists. Sign in first and bind this provider in profile settings.",
            );
          }
          userId = existingUser.id;
        } else {
          if (!providerCfg.allowSignUp) {
            throw new GatewayError(
              403,
              "registration_disabled",
              "Sign-up via this OAuth provider is disabled",
            );
          }
          userId = crypto.randomUUID();
          const orgId = crypto.randomUUID();
          const billingAccountId = crypto.randomUUID();
          const randomLockedHash = await hashPassword(randomBytes(32).toString("hex"));
          const displayName =
            identity.displayName || identity.username || identity.email.split("@")[0] || "User";
          await tx.insert(users).values({
            id: userId,
            email: identity.email,
            passwordHash: randomLockedHash,
            passwordSet: false,
            displayName,
            isPlatformAdmin: false,
            status: "ACTIVE",
          });
          await tx.insert(organizations).values({
            id: orgId,
            slug: `personal-${userId.replaceAll("-", "").slice(0, 16)}`,
            name: `${displayName}'s Workspace`,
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
            name: displayName,
            currency: deps.config.selfServiceBillingUnit,
            gatewaySynced: false,
            syncStatus: "PENDING",
          });
          createdNew = true;
          defaultOrgId = orgId;
          defaultBillingAccountId = billingAccountId;
        }

        await tx.execute(sql`
          INSERT INTO public.user_oauth_identities (
            id, user_id, provider, provider_user_id, provider_email, provider_username, avatar_url
          )
          VALUES (
            ${crypto.randomUUID()}, ${userId}, ${provider}, ${identity.providerUserId},
            ${identity.email}, ${identity.username}, ${identity.avatarUrl}
          )
          ON CONFLICT (user_id, provider) DO UPDATE SET
            provider_email = EXCLUDED.provider_email,
            provider_username = EXCLUDED.provider_username,
            avatar_url = EXCLUDED.avatar_url,
            updated_at = clock_timestamp()
        `);
      }

      const [account] = await tx.select().from(users).where(eq(users.id, userId)).for("update");
      if (!account) {
        throw new GatewayError(401, "invalid_credentials", "Account not found");
      }
      assertAccountCanUseScope(account, "CLIENT");

      const now = Date.now();
      const accessToken = generateOpaqueToken("stg_sess_");
      const refreshToken = generateOpaqueToken("stg_ref_");
      const expiresAt = new Date(now + deps.config.sessionTtlMs);
      const refreshExpiresAt = new Date(now + deps.config.refreshTtlMs);
      const sessionId = crypto.randomUUID();
      await tx.insert(sessions).values({
        id: sessionId,
        userId: account.id,
        scope: "CLIENT",
        tokenHash: sha256Hex(accessToken),
        refreshTokenHash: sha256Hex(refreshToken),
        expiresAt,
        refreshExpiresAt,
        userAgent,
        ipAddress,
      });

      return {
        createdNew,
        defaultOrgId,
        defaultBillingAccountId,
        user: {
          id: account.id,
          email: account.email,
          username: account.username,
          display_name: account.displayName,
          has_password: account.passwordSet,
          is_platform_admin: false,
        },
        session_id: sessionId,
        access_token: accessToken,
        refresh_token: refreshToken,
        expires_at: expiresAt.toISOString(),
        refresh_expires_at: refreshExpiresAt.toISOString(),
      };
    });

    if (loginResult.defaultBillingAccountId) {
      await deps.sync.admission
        .ensureBillingAccountSynced(loginResult.defaultBillingAccountId)
        .catch(() => undefined);
    }

    await recordAuditLog(deps.orm, {
      actor: { id: loginResult.user.id, email: loginResult.user.email },
      action: loginResult.createdNew ? "auth.oauth_register" : "auth.oauth_login",
      targetType: "user",
      targetId: loginResult.user.id,
      metadata: { provider },
    });

    return c.json(loginResult, loginResult.createdNew ? 201 : 200);
  });

  app.delete("/:provider", auth, async (c) => {
    const provider = parseProvider(c.req.param("provider"));
    const user = c.get("user");
    await deps.orm.transaction(async (tx) => {
      const [account] = await tx
        .select({ passwordSet: users.passwordSet })
        .from(users)
        .where(eq(users.id, user.id))
        .for("update");
      const others = await tx.execute(sql`
        SELECT provider FROM public.user_oauth_identities
        WHERE user_id = ${user.id} AND provider <> ${provider}
      `);
      if (!account?.passwordSet && others.length === 0) {
        throw new GatewayError(
          400,
          "last_auth_method",
          "Set a password or link another OAuth provider before unbinding",
        );
      }
      const deleted = await tx.execute(sql`
        DELETE FROM public.user_oauth_identities
        WHERE user_id = ${user.id} AND provider = ${provider}
        RETURNING id
      `);
      if (deleted.length === 0) {
        throw new GatewayError(404, "not_found", "OAuth binding not found");
      }
    });
    await recordAuditLog(deps.orm, {
      actor: user,
      action: "auth.oauth_unbind",
      targetType: "user",
      targetId: user.id,
      metadata: { provider },
    });
    return c.json({ ok: true, provider });
  });

  return app;
}
