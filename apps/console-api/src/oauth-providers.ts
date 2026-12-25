import { createPublicKey, createVerify, type JsonWebKeyInput, type KeyObject } from "node:crypto";
import { GatewayError, httpUrlSchema } from "@gateway/contracts";
import type { OAuthProvider } from "@gateway/db";
import { safeFetch, secureEqual } from "@gateway/runtime";
import type { GitHubOAuthConfig, GoogleOAuthConfig } from "./config.ts";
import type { ConsoleDeps } from "./deps.ts";
import type { StoredOAuthState } from "./oauth-store.ts";

export type OAuthFetchFn = (url: URL, init: RequestInit) => Promise<Response>;

export type VerifiedOAuthProfile = {
  readonly provider: OAuthProvider;
  readonly providerAccountId: string;
  readonly email: string;
  readonly name: string;
  readonly avatarUrl: string | null;
};

type JwksCacheEntry = {
  readonly keys: ReadonlyMap<string, KeyObject>;
  readonly fetchedAtMs: number;
};

export type JwksResolver = {
  getKey(jwksUrl: string, kid: string): Promise<KeyObject | null>;
};

const invalidToken = (message: string) => new GatewayError(401, "oauth_invalid_token", message);

function sanitizeOAuthAvatarUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  return httpUrlSchema.safeParse(trimmed).success ? trimmed : null;
}

function decodeBase64UrlJson(segment: string): Record<string, unknown> {
  const raw: unknown = JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw invalidToken("Malformed JWT segment");
  }
  return raw as Record<string, unknown>;
}

async function performOAuthFetch(
  deps: ConsoleDeps,
  url: URL,
  init: RequestInit,
): Promise<Response> {
  if (deps.oauthFetch) return deps.oauthFetch(url, init);
  return safeFetch(
    url,
    { ...init, dispatchDeadline: performance.now() + 15_000 },
    deps.config.allowPrivateUpstream,
    deps.config.privateUpstreamCidrs,
  );
}

export async function exchangeGitHubProfile(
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
  const providerAccountId =
    typeof userJson.id === "number" || typeof userJson.id === "string"
      ? String(userJson.id).trim()
      : "";
  if (!providerAccountId) {
    throw new GatewayError(401, "oauth_profile_failed", "GitHub user id missing");
  }
  if (!Array.isArray(emailsJson)) {
    throw new GatewayError(401, "oauth_unverified_email", "GitHub email list unavailable");
  }
  const primaryVerified = emailsJson.find(
    (entry): entry is Record<string, unknown> =>
      Boolean(entry) &&
      typeof entry === "object" &&
      !Array.isArray(entry) &&
      (entry as Record<string, unknown>).primary === true &&
      (entry as Record<string, unknown>).verified === true &&
      typeof (entry as Record<string, unknown>).email === "string" &&
      String((entry as Record<string, unknown>).email).trim().length > 0,
  );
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
  return {
    provider: "github",
    providerAccountId,
    email,
    name: displayName.slice(0, 120),
    avatarUrl: sanitizeOAuthAvatarUrl(userJson.avatar_url),
  };
}

export function createJwksResolver(deps: ConsoleDeps): JwksResolver {
  const cache = new Map<string, JwksCacheEntry>();
  const ttlMs = 300_000;

  async function fetchJwks(jwksUrl: string): Promise<ReadonlyMap<string, KeyObject>> {
    const res = await performOAuthFetch(deps, new URL(jwksUrl), {
      method: "GET",
      headers: { accept: "application/json" },
    });
    if (!res.ok) throw new GatewayError(502, "oauth_jwks_failed", "Failed to fetch Google JWKS");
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
      return (await fetchJwks(jwksUrl)).get(kid) ?? null;
    },
  };
}

async function verifyGoogleIdToken(
  idToken: string,
  cfg: GoogleOAuthConfig,
  expectedNonce: string,
  jwks: JwksResolver,
): Promise<VerifiedOAuthProfile> {
  const parts = idToken.split(".");
  if (parts.length !== 3) throw invalidToken("Malformed Google ID token");
  const [headerB64, payloadB64, sigB64] = parts as [string, string, string];
  let header: Record<string, unknown>;
  let claims: Record<string, unknown>;
  try {
    header = decodeBase64UrlJson(headerB64);
    claims = decodeBase64UrlJson(payloadB64);
  } catch {
    throw invalidToken("Unable to decode Google ID token");
  }
  if (header.alg !== "RS256" || typeof header.kid !== "string" || !header.kid) {
    throw invalidToken("Unsupported Google ID token algorithm");
  }
  const key = await jwks.getKey(cfg.jwksUrl, header.kid);
  if (!key) throw invalidToken("Unknown Google signing key id");
  const validSig = createVerify("RSA-SHA256")
    .update(`${headerB64}.${payloadB64}`)
    .verify(key, Buffer.from(sigB64, "base64url"));
  if (!validSig) throw invalidToken("Invalid Google ID token signature");
  if (claims.iss !== "https://accounts.google.com" && claims.iss !== "accounts.google.com") {
    throw invalidToken("Invalid Google token issuer");
  }
  const aud = claims.aud;
  const audMatches =
    aud === cfg.clientId ||
    (Array.isArray(aud) && aud.includes(cfg.clientId) && claims.azp === cfg.clientId);
  if (!audMatches) throw invalidToken("Google token audience mismatch");
  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof claims.exp !== "number" || claims.exp <= nowSec) {
    throw invalidToken("Google ID token expired");
  }
  if (typeof claims.nbf === "number" && claims.nbf > nowSec + 60) {
    throw invalidToken("Google ID token not yet valid");
  }
  if (typeof claims.nonce !== "string" || !secureEqual(claims.nonce, expectedNonce)) {
    throw invalidToken("Google ID token nonce mismatch");
  }
  if (claims.email_verified !== true || typeof claims.email !== "string" || !claims.email.trim()) {
    throw new GatewayError(403, "oauth_unverified_email", "Google email must be verified");
  }
  if (typeof claims.sub !== "string" || !claims.sub.trim()) {
    throw invalidToken("Google subject missing");
  }
  const email = claims.email.trim().toLowerCase();
  const displayName =
    (typeof claims.name === "string" && claims.name.trim()) || email.split("@")[0] || "Developer";
  return {
    provider: "google",
    providerAccountId: claims.sub.trim(),
    email,
    name: displayName.slice(0, 120),
    avatarUrl: sanitizeOAuthAvatarUrl(claims.picture),
  };
}

export async function exchangeGoogleProfile(
  deps: ConsoleDeps,
  cfg: GoogleOAuthConfig,
  code: string,
  state: StoredOAuthState,
  jwks: JwksResolver,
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
    headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });
  if (!tokenRes.ok) {
    throw new GatewayError(401, "oauth_token_exchange_failed", "Google token exchange failed");
  }
  const tokenPayload = (await tokenRes.json()) as Record<string, unknown>;
  const idToken = typeof tokenPayload.id_token === "string" ? tokenPayload.id_token.trim() : "";
  if (!idToken) throw invalidToken("Google token response missing id_token");
  return verifyGoogleIdToken(idToken, cfg, state.googleNonce, jwks);
}
