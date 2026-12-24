import {
  createHash,
  createPublicKey,
  createVerify,
  randomBytes,
  type JsonWebKeyInput,
  type KeyObject,
} from "node:crypto";
import {
  GatewayError,
  httpUrlSchema,
  isSafeReturnTo,
  oauthCallbackQuerySchema,
  oauthProviderSchema,
  oauthStartQuerySchema,
} from "@gateway/contracts";
import type { OAuthProvider } from "@gateway/db";
import type { SettlementCurrency } from "@gateway/kernel";
import { safeFetch, secureEqual, sha256 } from "@gateway/runtime";
import { RedisClient, type SQL } from "bun";
import type { Hono } from "hono";
import type { GitHubOAuthConfig, GoogleOAuthConfig } from "./config.ts";
import type { ConsoleDeps, ConsoleEnv } from "./deps.ts";
import { getClientIp, handleConsoleError, parseQuery } from "./http.ts";
import {
  createOrgWithWalletInTx,
  defaultPersonalOrgName,
  maybeApplySignupBonus,
  readDefaultSettlementCurrency,
  resolveReferralOrgId,
} from "./org-provisioning.ts";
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

const MAX_MEMORY_OAUTH_STATES = 10_000;

function sanitizeOAuthAvatarUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  return httpUrlSchema.safeParse(trimmed).success ? trimmed : null;
}

export type OAuthFetchFn = (url: URL, init: RequestInit) => Promise<Response>;

export type StoredOAuthState = {
  readonly provider: OAuthProvider;
  readonly codeVerifier: string;
  readonly cookieNonceHash: string;
  readonly googleNonce: string;
  readonly returnTo: string;
  readonly referralCode: string | null;
  readonly redirectUri: string;
};

export type OAuthStateStore = {
  set(state: string, payload: StoredOAuthState, ttlSec: number): Promise<void>;
  consume(state: string): Promise<StoredOAuthState | null>;
  close(): Promise<void>;
};

export function createOAuthStateStore(options: {
  readonly redisUrl: string | undefined;
  readonly redisKeyPrefix: string;
}): OAuthStateStore {
  if (!options.redisUrl) {
    const entries = new Map<string, { payload: StoredOAuthState; expiresAtMs: number }>();
    return {
      async set(state, payload, ttlSec) {
        const now = Date.now();
        for (const [k, v] of entries) {
          if (v.expiresAtMs <= now) entries.delete(k);
        }
        while (entries.size >= MAX_MEMORY_OAUTH_STATES) {
          const oldest = entries.keys().next().value;
          if (oldest === undefined) break;
          entries.delete(oldest);
        }
        entries.set(state, { payload, expiresAtMs: now + ttlSec * 1000 });
      },
      async consume(state) {
        const hit = entries.get(state);
        if (!hit) return null;
        entries.delete(state);
        if (hit.expiresAtMs <= Date.now()) return null;
        return hit.payload;
      },
      async close() {
        entries.clear();
      },
    };
  }

  const client = new RedisClient(options.redisUrl, {
    connectionTimeout: 2000,
    enableOfflineQueue: false,
    autoReconnect: true,
    maxRetries: 2,
  });
  let connecting: Promise<void> | null = null;
  let closed = false;
  const keyFor = (state: string) => `${options.redisKeyPrefix}:oauth_state:${state}`;

  async function send(cmd: string, args: readonly (string | number)[]): Promise<unknown> {
    if (closed) throw new GatewayError(503, "oauth_state_unavailable", "OAuth state store closed");
    if (!client.connected) {
      if (!connecting) {
        connecting = client.connect().finally(() => {
          connecting = null;
        });
      }
      await connecting;
    }
    return client.send(cmd, args) as Promise<unknown>;
  }

  return {
    async set(state, payload, ttlSec) {
      await send("SET", [
        keyFor(state),
        JSON.stringify(payload),
        "EX",
        Math.max(1, Math.trunc(ttlSec)),
      ]);
    },
    async consume(state) {
      const raw = await send("GETDEL", [keyFor(state)]);
      if (typeof raw !== "string" || raw.length === 0) return null;
      try {
        return JSON.parse(raw) as StoredOAuthState;
      } catch {
        return null;
      }
    },
    async close() {
      closed = true;
      client.close();
    },
  };
}

export function createPkcePair(): { codeVerifier: string; codeChallenge: string } {
  const codeVerifier = randomBytes(32).toString("base64url");
  const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");
  return { codeVerifier, codeChallenge };
}

type JwksCacheEntry = {
  readonly keys: ReadonlyMap<string, KeyObject>;
  readonly fetchedAtMs: number;
};

function decodeBase64UrlJson(segment: string): Record<string, unknown> {
  const raw: unknown = JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new GatewayError(401, "oauth_invalid_token", "Malformed JWT segment");
  }
  return raw as Record<string, unknown>;
}

async function performOAuthFetch(
  deps: ConsoleDeps,
  url: URL,
  init: RequestInit,
): Promise<Response> {
  if (deps.oauthFetch) {
    return deps.oauthFetch(url, init);
  }
  return safeFetch(
    url,
    { ...init, dispatchDeadline: performance.now() + 15_000 },
    deps.config.allowPrivateUpstream,
    deps.config.privateUpstreamCidrs,
  );
}

type VerifiedOAuthProfile = {
  readonly provider: OAuthProvider;
  readonly providerAccountId: string;
  readonly email: string;
  readonly name: string;
  readonly avatarUrl: string | null;
};

async function exchangeGitHubProfile(
  deps: ConsoleDeps,
  cfg: GitHubOAuthConfig,
  code: string,
  state: StoredOAuthState,
): Promise<VerifiedOAuthProfile> {
  const tokenRes = await performOAuthFetch(deps, new URL(cfg.tokenUrl), {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      "user-agent": "super-token-gateway",
    },
    body: JSON.stringify({
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      code,
      redirect_uri: state.redirectUri,
      code_verifier: state.codeVerifier,
    }),
  });
  if (!tokenRes.ok) {
    throw new GatewayError(401, "oauth_token_exchange_failed", "GitHub token exchange failed");
  }
  const tokenPayload = (await tokenRes.json()) as Record<string, unknown>;
  const accessToken =
    typeof tokenPayload.access_token === "string" ? tokenPayload.access_token.trim() : "";
  if (!accessToken) {
    throw new GatewayError(401, "oauth_token_exchange_failed", "Missing GitHub access token");
  }

  const authHeaders = {
    accept: "application/vnd.github+json",
    authorization: `Bearer ${accessToken}`,
    "user-agent": "super-token-gateway",
  };
  const [userRes, emailsRes] = await Promise.all([
    performOAuthFetch(deps, new URL(cfg.userApiUrl), { method: "GET", headers: authHeaders }),
    performOAuthFetch(deps, new URL(cfg.emailsApiUrl), { method: "GET", headers: authHeaders }),
  ]);
  if (!userRes.ok || !emailsRes.ok) {
    throw new GatewayError(401, "oauth_profile_failed", "Failed to fetch GitHub user profile");
  }
  const userJson = (await userRes.json()) as Record<string, unknown>;
  const emailsJson: unknown = await emailsRes.json();
  const rawId = userJson.id;
  const providerAccountId =
    typeof rawId === "number" || typeof rawId === "string" ? String(rawId).trim() : "";
  if (!providerAccountId) {
    throw new GatewayError(401, "oauth_profile_failed", "GitHub user id missing");
  }
  if (!Array.isArray(emailsJson)) {
    throw new GatewayError(401, "oauth_unverified_email", "GitHub email list unavailable");
  }
  const primaryVerified = emailsJson.find((entry): entry is Record<string, unknown> => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false;
    const rec = entry as Record<string, unknown>;
    return (
      rec.primary === true &&
      rec.verified === true &&
      typeof rec.email === "string" &&
      rec.email.trim().length > 0
    );
  });
  if (!primaryVerified) {
    throw new GatewayError(
      403,
      "oauth_unverified_email",
      "GitHub account must have a primary verified email",
    );
  }
  const email = String(primaryVerified.email).trim().toLowerCase();
  const displayName =
    (typeof userJson.name === "string" && userJson.name.trim()) ||
    (typeof userJson.login === "string" && userJson.login.trim()) ||
    email.split("@")[0] ||
    "Developer";
  const avatarUrl = sanitizeOAuthAvatarUrl(userJson.avatar_url);
  return {
    provider: "github",
    providerAccountId,
    email,
    name: displayName.slice(0, 120),
    avatarUrl,
  };
}

function createJwksResolver(deps: ConsoleDeps) {
  const cache = new Map<string, JwksCacheEntry>();
  const ttlMs = 300_000;

  async function fetchJwks(jwksUrl: string): Promise<ReadonlyMap<string, KeyObject>> {
    const res = await performOAuthFetch(deps, new URL(jwksUrl), {
      method: "GET",
      headers: { accept: "application/json" },
    });
    if (!res.ok) {
      throw new GatewayError(502, "oauth_jwks_failed", "Failed to fetch Google JWKS");
    }
    const payload = (await res.json()) as { keys?: unknown };
    if (!Array.isArray(payload.keys)) {
      throw new GatewayError(502, "oauth_jwks_failed", "Invalid Google JWKS payload");
    }
    const keys = new Map<string, KeyObject>();
    for (const rawKey of payload.keys) {
      if (!rawKey || typeof rawKey !== "object" || Array.isArray(rawKey)) continue;
      const rec = rawKey as Record<string, unknown>;
      if (rec.kty !== "RSA" || typeof rec.kid !== "string" || !rec.kid) continue;
      try {
        keys.set(rec.kid, createPublicKey({ key: rec as JsonWebKeyInput["key"], format: "jwk" }));
      } catch {
        continue;
      }
    }
    cache.set(jwksUrl, { keys, fetchedAtMs: Date.now() });
    return keys;
  }

  return {
    async getKey(jwksUrl: string, kid: string): Promise<KeyObject | null> {
      const existing = cache.get(jwksUrl);
      if (existing && Date.now() - existing.fetchedAtMs < ttlMs) {
        const hit = existing.keys.get(kid);
        if (hit) return hit;
      }
      const refreshed = await fetchJwks(jwksUrl);
      return refreshed.get(kid) ?? null;
    },
  };
}

async function verifyGoogleIdToken(
  idToken: string,
  cfg: GoogleOAuthConfig,
  expectedNonce: string,
  jwks: ReturnType<typeof createJwksResolver>,
): Promise<VerifiedOAuthProfile> {
  const parts = idToken.split(".");
  if (parts.length !== 3) {
    throw new GatewayError(401, "oauth_invalid_token", "Malformed Google ID token");
  }
  const [headerB64, payloadB64, sigB64] = parts as [string, string, string];
  let header: Record<string, unknown>;
  let claims: Record<string, unknown>;
  try {
    header = decodeBase64UrlJson(headerB64);
    claims = decodeBase64UrlJson(payloadB64);
  } catch {
    throw new GatewayError(401, "oauth_invalid_token", "Unable to decode Google ID token");
  }
  if (header.alg !== "RS256" || typeof header.kid !== "string" || !header.kid) {
    throw new GatewayError(401, "oauth_invalid_token", "Unsupported Google ID token algorithm");
  }
  const key = await jwks.getKey(cfg.jwksUrl, header.kid);
  if (!key) {
    throw new GatewayError(401, "oauth_invalid_token", "Unknown Google signing key id");
  }
  const validSig = createVerify("RSA-SHA256")
    .update(`${headerB64}.${payloadB64}`)
    .verify(key, Buffer.from(sigB64, "base64url"));
  if (!validSig) {
    throw new GatewayError(401, "oauth_invalid_token", "Invalid Google ID token signature");
  }
  const iss = claims.iss;
  if (iss !== "https://accounts.google.com" && iss !== "accounts.google.com") {
    throw new GatewayError(401, "oauth_invalid_token", "Invalid Google token issuer");
  }
  const aud = claims.aud;
  const audMatches =
    aud === cfg.clientId ||
    (Array.isArray(aud) && aud.includes(cfg.clientId) && claims.azp === cfg.clientId);
  if (!audMatches) {
    throw new GatewayError(401, "oauth_invalid_token", "Google token audience mismatch");
  }
  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof claims.exp !== "number" || claims.exp <= nowSec) {
    throw new GatewayError(401, "oauth_invalid_token", "Google ID token expired");
  }
  if (typeof claims.nbf === "number" && claims.nbf > nowSec + 60) {
    throw new GatewayError(401, "oauth_invalid_token", "Google ID token not yet valid");
  }
  if (typeof claims.nonce !== "string" || !secureEqual(claims.nonce, expectedNonce)) {
    throw new GatewayError(401, "oauth_invalid_token", "Google ID token nonce mismatch");
  }
  if (claims.email_verified !== true || typeof claims.email !== "string" || !claims.email.trim()) {
    throw new GatewayError(403, "oauth_unverified_email", "Google email must be verified");
  }
  if (typeof claims.sub !== "string" || !claims.sub.trim()) {
    throw new GatewayError(401, "oauth_invalid_token", "Google subject missing");
  }
  const email = claims.email.trim().toLowerCase();
  const displayName =
    (typeof claims.name === "string" && claims.name.trim()) || email.split("@")[0] || "Developer";
  const avatarUrl = sanitizeOAuthAvatarUrl(claims.picture);
  return {
    provider: "google",
    providerAccountId: claims.sub.trim(),
    email,
    name: displayName.slice(0, 120),
    avatarUrl,
  };
}

async function exchangeGoogleProfile(
  deps: ConsoleDeps,
  cfg: GoogleOAuthConfig,
  code: string,
  state: StoredOAuthState,
  jwks: ReturnType<typeof createJwksResolver>,
): Promise<VerifiedOAuthProfile> {
  const form = new URLSearchParams({
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    code,
    redirect_uri: state.redirectUri,
    code_verifier: state.codeVerifier,
    grant_type: "authorization_code",
  });
  const tokenRes = await performOAuthFetch(deps, new URL(cfg.tokenUrl), {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/x-www-form-urlencoded",
    },
    body: form.toString(),
  });
  if (!tokenRes.ok) {
    throw new GatewayError(401, "oauth_token_exchange_failed", "Google token exchange failed");
  }
  const tokenPayload = (await tokenRes.json()) as Record<string, unknown>;
  const idToken = typeof tokenPayload.id_token === "string" ? tokenPayload.id_token.trim() : "";
  if (!idToken) {
    throw new GatewayError(401, "oauth_invalid_token", "Google token response missing id_token");
  }
  return verifyGoogleIdToken(idToken, cfg, state.googleNonce, jwks);
}

type UserLockRow = {
  id: string;
  email: string;
  email_verified: boolean;
  disabled: boolean;
};

async function resolveOAuthAccountTx(
  tx: SQL,
  profile: VerifiedOAuthProfile,
  referralCode: string | null,
): Promise<{
  readonly userId: string;
  readonly revokedKeyHashes: readonly string[];
  readonly newPersonalOrg: { readonly id: string; readonly currency: SettlementCurrency } | null;
}> {
  const [linked] = await tx<{ user_id: string }[]>`
    SELECT user_id
    FROM public.oauth_accounts
    WHERE provider = ${profile.provider} AND provider_account_id = ${profile.providerAccountId}
  `;
  if (linked) {
    const [existingUser] = await tx<UserLockRow[]>`
      SELECT id, email, email_verified, disabled
      FROM public.users
      WHERE id = ${linked.user_id}::uuid
      FOR UPDATE
    `;
    if (!existingUser) {
      throw new GatewayError(401, "unauthorized", "Linked account no longer exists");
    }
    if (existingUser.disabled) {
      throw new GatewayError(403, "account_disabled", "User account is disabled");
    }
    await tx`
      UPDATE public.users
      SET
        name = COALESCE(NULLIF(name, ''), ${profile.name}),
        avatar_url = COALESCE(avatar_url, ${profile.avatarUrl})
      WHERE id = ${existingUser.id}::uuid
    `;
    return { userId: existingUser.id, revokedKeyHashes: [], newPersonalOrg: null };
  }

  const [byEmail] = await tx<UserLockRow[]>`
    SELECT id, email, email_verified, disabled
    FROM public.users
    WHERE email = ${profile.email}
    FOR UPDATE
  `;
  if (byEmail) {
    if (byEmail.disabled) {
      throw new GatewayError(403, "account_disabled", "User account is disabled");
    }
    const revokedKeyHashes: string[] = [];
    let newPersonalOrg: { readonly id: string; readonly currency: SettlementCurrency } | null =
      null;
    if (!byEmail.email_verified) {
      await tx`
        UPDATE public.users
        SET
          password_hash = NULL,
          email_verified = true,
          name = ${profile.name},
          avatar_url = ${profile.avatarUrl}
        WHERE id = ${byEmail.id}::uuid
      `;
      await tx`DELETE FROM public.sessions WHERE user_id = ${byEmail.id}::uuid`;
      const revokedKeys = await tx<{ key_hash: string }[]>`
        UPDATE public.api_keys
        SET enabled = false, revoked_at = COALESCE(revoked_at, now())
        WHERE member_user_id = ${byEmail.id}::uuid
          OR created_by_user_id = ${byEmail.id}::uuid
          OR organization_id IN (
            SELECT o.id
            FROM public.organizations o
            JOIN public.org_members m ON m.organization_id = o.id
            WHERE m.user_id = ${byEmail.id}::uuid
              AND o.kind = 'PERSONAL'
              AND m.role = 'OWNER'
          )
        RETURNING key_hash
      `;
      for (const row of revokedKeys) revokedKeyHashes.push(row.key_hash);
      await tx`
        DELETE FROM public.org_invitations
        WHERE accepted_at IS NULL
          AND (
            invited_by_user_id = ${byEmail.id}::uuid
            OR organization_id IN (
              SELECT o.id
              FROM public.organizations o
              JOIN public.org_members m ON m.organization_id = o.id
              WHERE m.user_id = ${byEmail.id}::uuid
                AND o.kind = 'PERSONAL'
                AND m.role = 'OWNER'
            )
          )
      `;
      await tx`
        DELETE FROM public.org_members
        WHERE (
          user_id = ${byEmail.id}::uuid
          AND organization_id NOT IN (
            SELECT o.id
            FROM public.organizations o
            JOIN public.org_members m ON m.organization_id = o.id
            WHERE m.user_id = ${byEmail.id}::uuid
              AND o.kind = 'PERSONAL'
              AND m.role = 'OWNER'
          )
        ) OR (
          user_id <> ${byEmail.id}::uuid
          AND organization_id IN (
            SELECT o.id
            FROM public.organizations o
            JOIN public.org_members m ON m.organization_id = o.id
            WHERE m.user_id = ${byEmail.id}::uuid
              AND o.kind = 'PERSONAL'
              AND m.role = 'OWNER'
          )
        )
      `;
      let validRefOrgId: string | null = null;
      if (referralCode) {
        const candidateRefId = await resolveReferralOrgId(tx, referralCode);
        if (candidateRefId) {
          const [selfMember] = await tx<{ user_id: string }[]>`
            SELECT user_id
            FROM public.org_members
            WHERE organization_id = ${candidateRefId}::uuid AND user_id = ${byEmail.id}::uuid
          `;
          if (!selfMember) validRefOrgId = candidateRefId;
        }
      }
      const personalOrgs = await tx<{ id: string }[]>`
        UPDATE public.organizations
        SET referred_by_org_id = ${validRefOrgId}::uuid
        WHERE id IN (
          SELECT o.id
          FROM public.organizations o
          JOIN public.org_members m ON m.organization_id = o.id
          WHERE m.user_id = ${byEmail.id}::uuid
            AND o.kind = 'PERSONAL'
            AND m.role = 'OWNER'
        )
        RETURNING id
      `;
      if (personalOrgs.length === 0) {
        const currency = await readDefaultSettlementCurrency(tx);
        const org = await createOrgWithWalletInTx(tx, {
          ownerUserId: byEmail.id,
          name: defaultPersonalOrgName(profile.name),
          kind: "PERSONAL",
          settlementCurrency: currency,
          referredByOrgId: validRefOrgId,
        });
        newPersonalOrg = { id: org.id, currency };
      }
    } else {
      await tx`
        UPDATE public.users
        SET
          name = COALESCE(NULLIF(name, ''), ${profile.name}),
          avatar_url = COALESCE(avatar_url, ${profile.avatarUrl})
        WHERE id = ${byEmail.id}::uuid
      `;
    }
    await tx`
      INSERT INTO public.oauth_accounts (user_id, provider, provider_account_id, email)
      VALUES (${byEmail.id}::uuid, ${profile.provider}, ${profile.providerAccountId}, ${profile.email})
    `;
    return { userId: byEmail.id, revokedKeyHashes, newPersonalOrg };
  }

  const [created] = await tx<{ id: string }[]>`
    INSERT INTO public.users (email, email_verified, password_hash, name, avatar_url, role)
    VALUES (${profile.email}, true, NULL, ${profile.name}, ${profile.avatarUrl}, 'USER')
    RETURNING id
  `;
  const userId = created!.id;
  const currency = await readDefaultSettlementCurrency(tx);
  const referredByOrgId = await resolveReferralOrgId(tx, referralCode ?? undefined);
  const org = await createOrgWithWalletInTx(tx, {
    ownerUserId: userId,
    name: defaultPersonalOrgName(profile.name),
    kind: "PERSONAL",
    settlementCurrency: currency,
    referredByOrgId,
  });
  await tx`
    INSERT INTO public.oauth_accounts (user_id, provider, provider_account_id, email)
    VALUES (${userId}::uuid, ${profile.provider}, ${profile.providerAccountId}, ${profile.email})
  `;
  return { userId, revokedKeyHashes: [], newPersonalOrg: { id: org.id, currency } };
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

    const nonceCookie = formatHostOnlyCookie(
      getOAuthNonceCookieName(deps.config.insecureLocalDev),
      cookieNonce,
      {
        maxAgeSec: deps.config.oauthStateTtlSec,
        insecureLocalDev: deps.config.insecureLocalDev,
      },
    );
    appendSetCookie(c, nonceCookie);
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
        return { ...resolved, cookieHeader: createdSession.cookieHeader };
      });

      if (outcome.revokedKeyHashes.length > 0) {
        await deps.invalidator.revokeApiKeyHashes(outcome.revokedKeyHashes);
      }
      if (outcome.newPersonalOrg) {
        await maybeApplySignupBonus(
          deps,
          outcome.newPersonalOrg.id,
          outcome.newPersonalOrg.currency,
        );
      }
      deps.metrics.oauthLogins += 1;
      appendSetCookie(c, clearNonceCookie);
      appendSetCookie(c, outcome.cookieHeader);
      return c.redirect(stored.returnTo, 302);
    } catch (error) {
      const response = handleConsoleError(c, error);
      response.headers.append("Set-Cookie", clearNonceCookie);
      return response;
    }
  });
}
