import { createHash, randomBytes } from "node:crypto";
import { GatewayError } from "@gateway/contracts";
import type { SystemSettingsStore } from "./settings-store.ts";

export const oauthProviderIds = ["github", "google"] as const;
export type OAuthProviderId = (typeof oauthProviderIds)[number];

export type OAuthIdentity = {
  provider: OAuthProviderId;
  providerUserId: string;
  email: string | null;
  emailVerified: boolean;
  username: string | null;
  displayName: string | null;
  avatarUrl: string | null;
};

export type OAuthAuthorizationRequest = {
  provider: OAuthProviderId;
  state: string;
  codeChallenge: string;
  nonce?: string | undefined;
  redirectUri: string;
};

export type OAuthProviderConfig = {
  enabled: boolean;
  clientId: string;
  clientSecret: string;
  allowSignUp: boolean;
  scopes: string;
  hostedDomain?: string | undefined;
};

export function isOAuthProviderId(value: string): value is OAuthProviderId {
  return (oauthProviderIds as readonly string[]).includes(value);
}

export function generatePkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

export function createOAuthProviderRegistry(
  settings: SystemSettingsStore,
  fetchImpl: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> = fetch,
) {
  async function loadConfig(provider: OAuthProviderId): Promise<OAuthProviderConfig> {
    if (provider === "github") {
      const s = await settings.get("oauth/github");
      return {
        enabled: s.enabled && Boolean(s.config.client_id && s.secrets.client_secret),
        clientId: s.config.client_id,
        clientSecret: s.secrets.client_secret ?? "",
        allowSignUp: s.config.allow_sign_up,
        scopes: s.config.scopes || "read:user user:email",
      };
    }
    const s = await settings.get("oauth/google");
    return {
      enabled: s.enabled && Boolean(s.config.client_id && s.secrets.client_secret),
      clientId: s.config.client_id,
      clientSecret: s.secrets.client_secret ?? "",
      allowSignUp: s.config.allow_sign_up,
      scopes: "openid email profile",
      hostedDomain: s.config.hosted_domain || undefined,
    };
  }

  async function buildAuthorizeUrl(input: OAuthAuthorizationRequest): Promise<string> {
    const cfg = await loadConfig(input.provider);
    if (!cfg.enabled) {
      throw new GatewayError(403, "oauth_disabled", `${input.provider} OAuth is not enabled`);
    }
    if (input.provider === "github") {
      const url = new URL("https://github.com/login/oauth/authorize");
      url.searchParams.set("client_id", cfg.clientId);
      url.searchParams.set("redirect_uri", input.redirectUri);
      url.searchParams.set("scope", cfg.scopes);
      url.searchParams.set("state", input.state);
      return url.href;
    }
    const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    url.searchParams.set("client_id", cfg.clientId);
    url.searchParams.set("redirect_uri", input.redirectUri);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("scope", cfg.scopes);
    url.searchParams.set("state", input.state);
    url.searchParams.set("code_challenge", input.codeChallenge);
    url.searchParams.set("code_challenge_method", "S256");
    url.searchParams.set("access_type", "online");
    url.searchParams.set("prompt", "select_account");
    if (input.nonce) url.searchParams.set("nonce", input.nonce);
    if (cfg.hostedDomain) url.searchParams.set("hd", cfg.hostedDomain);
    return url.href;
  }

  async function exchangeCode(input: {
    provider: OAuthProviderId;
    code: string;
    codeVerifier: string;
    redirectUri: string;
    expectedNonce?: string | null | undefined;
  }): Promise<OAuthIdentity> {
    const cfg = await loadConfig(input.provider);
    if (!cfg.enabled) {
      throw new GatewayError(403, "oauth_disabled", `${input.provider} OAuth is not enabled`);
    }
    if (input.provider === "github") {
      return exchangeGitHub(cfg, input.code, input.redirectUri);
    }
    return exchangeGoogle(
      cfg,
      input.code,
      input.codeVerifier,
      input.redirectUri,
      input.expectedNonce,
    );
  }

  async function exchangeGitHub(
    cfg: OAuthProviderConfig,
    code: string,
    redirectUri: string,
  ): Promise<OAuthIdentity> {
    const tokenRes = await fetchImpl("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
        code,
        redirect_uri: redirectUri,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!tokenRes.ok) {
      await tokenRes.body?.cancel();
      throw new GatewayError(502, "oauth_exchange_failed", "GitHub token exchange failed");
    }
    const tokenData = (await tokenRes.json()) as { access_token?: string; error?: string };
    if (!tokenData.access_token) {
      throw new GatewayError(
        401,
        "oauth_exchange_failed",
        "GitHub authorization code was rejected",
      );
    }
    const headers = {
      authorization: `Bearer ${tokenData.access_token}`,
      accept: "application/vnd.github+json",
      "user-agent": "super-token-gateway-console",
    };
    const [profileRes, emailsRes] = await Promise.all([
      fetchImpl("https://api.github.com/user", { headers, signal: AbortSignal.timeout(10_000) }),
      fetchImpl("https://api.github.com/user/emails", {
        headers,
        signal: AbortSignal.timeout(10_000),
      }),
    ]);
    if (!profileRes.ok) {
      await profileRes.body?.cancel();
      await emailsRes.body?.cancel();
      throw new GatewayError(502, "oauth_profile_failed", "GitHub profile fetch failed");
    }
    const profile = (await profileRes.json()) as {
      id?: number | string;
      login?: string;
      name?: string | null;
      email?: string | null;
      avatar_url?: string | null;
    };
    let verifiedEmail: string | null = null;
    if (emailsRes.ok) {
      const emails = (await emailsRes.json()) as Array<{
        email?: string;
        primary?: boolean;
        verified?: boolean;
      }>;
      const primary = emails.find((item) => item.primary && item.verified && item.email);
      const anyVerified = emails.find((item) => item.verified && item.email);
      verifiedEmail = (primary?.email ?? anyVerified?.email ?? null)?.trim().toLowerCase() ?? null;
    } else {
      await emailsRes.body?.cancel();
    }
    if (!profile.id) {
      throw new GatewayError(502, "oauth_profile_failed", "GitHub profile missing user ID");
    }
    return {
      provider: "github",
      providerUserId: String(profile.id),
      email: verifiedEmail,
      emailVerified: Boolean(verifiedEmail),
      username: profile.login ?? null,
      displayName: profile.name?.trim() || profile.login || null,
      avatarUrl: profile.avatar_url ?? null,
    };
  }

  async function exchangeGoogle(
    cfg: OAuthProviderConfig,
    code: string,
    codeVerifier: string,
    redirectUri: string,
    expectedNonce?: string | null,
  ): Promise<OAuthIdentity> {
    const body = new URLSearchParams({
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      code,
      code_verifier: codeVerifier,
      grant_type: "authorization_code",
      redirect_uri: redirectUri,
    });
    const tokenRes = await fetchImpl("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: body.toString(),
      signal: AbortSignal.timeout(10_000),
    });
    if (!tokenRes.ok) {
      await tokenRes.body?.cancel();
      throw new GatewayError(
        401,
        "oauth_exchange_failed",
        "Google authorization code was rejected",
      );
    }
    const tokenData = (await tokenRes.json()) as { access_token?: string; id_token?: string };
    if (!tokenData.access_token) {
      throw new GatewayError(401, "oauth_exchange_failed", "Google did not return an access token");
    }
    if (expectedNonce && tokenData.id_token) {
      const parts = tokenData.id_token.split(".");
      if (parts.length === 3) {
        try {
          const payload = JSON.parse(Buffer.from(parts[1]!, "base64url").toString("utf8")) as {
            nonce?: string;
            aud?: string;
          };
          if (payload.nonce && payload.nonce !== expectedNonce) {
            throw new GatewayError(401, "oauth_nonce_mismatch", "Google OIDC nonce mismatch");
          }
          if (payload.aud && payload.aud !== cfg.clientId) {
            throw new GatewayError(401, "oauth_audience_mismatch", "Google OIDC audience mismatch");
          }
        } catch (error) {
          if (error instanceof GatewayError) throw error;
        }
      }
    }
    const userRes = await fetchImpl("https://openidconnect.googleapis.com/v1/userinfo", {
      headers: { authorization: `Bearer ${tokenData.access_token}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!userRes.ok) {
      await userRes.body?.cancel();
      throw new GatewayError(502, "oauth_profile_failed", "Google userinfo fetch failed");
    }
    const info = (await userRes.json()) as {
      sub?: string;
      email?: string;
      email_verified?: boolean;
      name?: string;
      picture?: string;
      hd?: string;
    };
    if (!info.sub) {
      throw new GatewayError(502, "oauth_profile_failed", "Google userinfo missing subject");
    }
    if (cfg.hostedDomain && info.hd?.toLowerCase() !== cfg.hostedDomain.toLowerCase()) {
      throw new GatewayError(403, "oauth_domain_denied", "Google account domain is not permitted");
    }
    const verified = info.email_verified === true && Boolean(info.email);
    return {
      provider: "google",
      providerUserId: info.sub,
      email: verified ? info.email!.trim().toLowerCase() : null,
      emailVerified: verified,
      username: null,
      displayName: info.name?.trim() || null,
      avatarUrl: info.picture ?? null,
    };
  }

  async function listEnabledProviders(): Promise<
    Array<{ id: OAuthProviderId; display_name: string; enabled: boolean; allow_sign_up: boolean }>
  > {
    const [github, google] = await Promise.all([loadConfig("github"), loadConfig("google")]);
    const list: Array<{
      id: OAuthProviderId;
      display_name: string;
      enabled: boolean;
      allow_sign_up: boolean;
    }> = [
      {
        id: "github",
        display_name: "GitHub",
        enabled: github.enabled,
        allow_sign_up: github.allowSignUp,
      },
      {
        id: "google",
        display_name: "Google",
        enabled: google.enabled,
        allow_sign_up: google.allowSignUp,
      },
    ];
    return list.filter((item) => item.enabled);
  }

  return { loadConfig, buildAuthorizeUrl, exchangeCode, listEnabledProviders };
}

export type OAuthProviderRegistry = ReturnType<typeof createOAuthProviderRegistry>;
