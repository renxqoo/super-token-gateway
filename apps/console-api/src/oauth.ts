import {
  GatewayError,
  isSafeReturnTo,
  oauthCallbackQuerySchema,
  oauthProviderSchema,
  oauthStartQuerySchema,
} from "@gateway/contracts";
import { secureEqual, sha256 } from "@gateway/runtime";
import type { Hono } from "hono";
import type { GitHubOAuthConfig, GoogleOAuthConfig } from "./config.ts";
import type { ConsoleDeps, ConsoleEnv } from "./deps.ts";
import { getClientIp, handleConsoleError, parseQuery, RateLimitExceededError } from "./http.ts";
import { resolveOAuthAccountTx } from "./oauth-account.ts";
import {
  createJwksResolver,
  exchangeGitHubProfile,
  exchangeGoogleProfile,
  type OAuthFetchFn,
} from "./oauth-providers.ts";
import {
  createOAuthStateStore,
  createPkcePair,
  type CreateOAuthStateStoreOptions,
  type OAuthStateStore,
  type StoredOAuthState,
} from "./oauth-store.ts";
import { maybeApplySignupBonusInTx, syncSignupBonusBalanceBestEffort } from "./org-provisioning.ts";
import {
  appendSetCookie,
  clearHostOnlyCookie,
  createSessionRecord,
  formatHostOnlyCookie,
  generateOpaqueToken,
  getOAuthNonceCookieName,
  readCookieValue,
  revokePriorSessionCookie,
} from "./security.ts";

export {
  createOAuthStateStore,
  createPkcePair,
  type CreateOAuthStateStoreOptions,
  type OAuthFetchFn,
  type OAuthStateStore,
  type StoredOAuthState,
};

function resolveCallbackRedirectTarget(
  stored: StoredOAuthState,
  primaryClientOrigin: string | undefined,
): string {
  if (!primaryClientOrigin) return stored.returnTo;
  try {
    if (new URL(stored.redirectUri).origin !== primaryClientOrigin) {
      return `${primaryClientOrigin}${stored.returnTo}`;
    }
  } catch {
    return `${primaryClientOrigin}${stored.returnTo}`;
  }
  return stored.returnTo;
}

export function registerOAuthRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  const jwks = createJwksResolver(deps);

  app.get("/api/v1/auth/oauth/providers", (c) =>
    c.json({
      github: Boolean(deps.config.oauth.github),
      google: Boolean(deps.config.oauth.google),
    }),
  );

  app.get("/api/v1/auth/oauth/:provider/start", async (c) => {
    const provider = oauthProviderSchema.parse(c.req.param("provider"));
    const query = parseQuery(c, oauthStartQuerySchema);
    const ip = getClientIp(c);
    const decision = await deps.authRateLimiter.checkAndConsumeIpAttempt({
      scope: "client",
      ip: ip ?? "unknown",
      bucket: "oauth-start",
      maxAttempts: 30,
      windowSec: 900,
    });
    if (!decision.allowed) {
      throw new RateLimitExceededError(
        "Too many OAuth login attempts; please try again later",
        decision.retryAfterSec,
      );
    }
    const cfg = provider === "github" ? deps.config.oauth.github : deps.config.oauth.google;
    if (!cfg) {
      throw new GatewayError(
        503,
        "oauth_provider_unconfigured",
        `OAuth ${provider} is not configured`,
      );
    }
    const baseOrigin = deps.config.clientOrigins[0] ?? new URL(c.req.url).origin;
    const redirectUri = cfg.redirectUri ?? `${baseOrigin}/api/v1/auth/oauth/${provider}/callback`;
    const state = generateOpaqueToken(24);
    const { codeVerifier, codeChallenge } = createPkcePair();
    const cookieNonce = generateOpaqueToken(24);
    const googleNonce = generateOpaqueToken(24);

    await deps.oauthStateStore.set(
      state,
      {
        provider,
        codeVerifier,
        cookieNonceHash: sha256(cookieNonce),
        googleNonce,
        returnTo: query.return_to ?? "/",
        referralCode: query.referral_code ?? null,
        redirectUri,
      },
      deps.config.oauthStateTtlSec,
    );

    const authorizeUrl = new URL(cfg.authorizeUrl);
    authorizeUrl.searchParams.set("client_id", cfg.clientId);
    authorizeUrl.searchParams.set("redirect_uri", redirectUri);
    authorizeUrl.searchParams.set("response_type", "code");
    authorizeUrl.searchParams.set("state", state);
    authorizeUrl.searchParams.set("code_challenge", codeChallenge);
    authorizeUrl.searchParams.set("code_challenge_method", "S256");
    if (provider === "github") {
      authorizeUrl.searchParams.set("scope", "read:user user:email");
    } else {
      authorizeUrl.searchParams.set("scope", "openid email profile");
      authorizeUrl.searchParams.set("nonce", googleNonce);
    }

    appendSetCookie(
      c,
      formatHostOnlyCookie(getOAuthNonceCookieName(deps.config.insecureLocalDev), cookieNonce, {
        maxAgeSec: deps.config.oauthStateTtlSec,
        insecureLocalDev: deps.config.insecureLocalDev,
      }),
    );
    return c.redirect(authorizeUrl.toString(), 302);
  });

  app.get("/api/v1/auth/oauth/:provider/callback", async (c) => {
    const nonceCookieName = getOAuthNonceCookieName(deps.config.insecureLocalDev);
    const clearNonceCookie = clearHostOnlyCookie(nonceCookieName, deps.config.insecureLocalDev);

    try {
      const provider = oauthProviderSchema.parse(c.req.param("provider"));
      const providerError = c.req.query("error")?.trim();
      if (providerError) {
        const stateParam = c.req.query("state")?.trim();
        if (stateParam && stateParam.length >= 16 && stateParam.length <= 256) {
          await deps.oauthStateStore.consume(stateParam).catch(() => null);
        }
        const errorDesc = c.req.query("error_description")?.trim();
        const code =
          providerError === "access_denied" ? "oauth_access_denied" : "oauth_provider_error";
        throw new GatewayError(
          400,
          code,
          errorDesc
            ? `OAuth ${provider} authorization failed: ${errorDesc.slice(0, 200)}`
            : `OAuth ${provider} authorization failed: ${providerError.slice(0, 64)}`,
        );
      }
      const query = parseQuery(c, oauthCallbackQuerySchema);
      const cfg = provider === "github" ? deps.config.oauth.github : deps.config.oauth.google;
      if (!cfg) {
        throw new GatewayError(
          503,
          "oauth_provider_unconfigured",
          `OAuth ${provider} is not configured`,
        );
      }

      const stored = await deps.oauthStateStore.consume(query.state);
      if (!stored || stored.provider !== provider) {
        throw new GatewayError(
          400,
          "oauth_invalid_state",
          "OAuth state is invalid, expired, or already used",
        );
      }
      const cookieNonce = readCookieValue(c.req.header("cookie"), nonceCookieName);
      if (!cookieNonce || !secureEqual(sha256(cookieNonce), stored.cookieNonceHash)) {
        throw new GatewayError(
          401,
          "oauth_nonce_mismatch",
          "OAuth browser binding verification failed",
        );
      }

      const profile =
        provider === "github"
          ? await exchangeGitHubProfile(deps, cfg as GitHubOAuthConfig, query.code, stored)
          : await exchangeGoogleProfile(deps, cfg as GoogleOAuthConfig, query.code, stored, jwks);

      const ip = getClientIp(c);
      const userAgent = c.req.header("user-agent")?.slice(0, 512) ?? null;
      const cookieHeader = c.req.header("cookie");
      if (!isSafeReturnTo(stored.returnTo)) {
        throw new GatewayError(400, "invalid_return_to", "Invalid OAuth return_to path");
      }
      const outcome = await deps.db.begin("isolation level read committed", async (tx) => {
        const resolved = await resolveOAuthAccountTx(tx, profile, stored.referralCode);
        const signupBonusSnapshot = resolved.newPersonalOrg
          ? await maybeApplySignupBonusInTx(
              tx,
              resolved.newPersonalOrg.id,
              resolved.newPersonalOrg.currency,
            )
          : null;
        await revokePriorSessionCookie({
          sql: tx,
          config: deps.config,
          audience: "client",
          cookieHeader,
        });
        const createdSession = await createSessionRecord({
          sql: tx,
          config: deps.config,
          userId: resolved.userId,
          audience: "client",
          ip,
          userAgent,
        });
        return {
          ...resolved,
          signupBonusSnapshot,
          cookieHeader: createdSession.cookieHeader,
        };
      });

      if (outcome.revokedKeyHashes.length > 0) {
        await deps.invalidator.revokeApiKeyHashes(outcome.revokedKeyHashes);
      }
      await syncSignupBonusBalanceBestEffort(deps.quotaGuard, outcome.signupBonusSnapshot);
      deps.metrics.oauthLogins += 1;
      appendSetCookie(c, clearNonceCookie);
      appendSetCookie(c, outcome.cookieHeader);
      return c.redirect(resolveCallbackRedirectTarget(stored, deps.config.clientOrigins[0]), 302);
    } catch (error) {
      const response = handleConsoleError(c, error);
      response.headers.append("Set-Cookie", clearNonceCookie);
      return response;
    }
  });
}
