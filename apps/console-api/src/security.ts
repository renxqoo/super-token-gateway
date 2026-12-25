import { randomBytes } from "node:crypto";
import type { AuthSessionResponse, AuthUserView } from "@gateway/contracts";
import type { SessionAudience, UserRole } from "@gateway/db";
import { verifier } from "@gateway/runtime";
import type { SQL } from "bun";
import type { Context, MiddlewareHandler } from "hono";
import type { ConsoleConfig } from "./config.ts";
import type { AuthContext, ConsoleEnv } from "./deps.ts";
import { errorJson, TS_ISO_FMT } from "./http.ts";

export {
  createAuthRateLimiter,
  type AuthRateLimitDecision,
  type AuthRateLimiter,
  type AuthRateLimiterInput,
  type AuthRateLimiterOptions,
  type IpRateLimitInput,
} from "./rate-limiter.ts";
export { createGatewayInvalidator, type GatewayInvalidator } from "./redis.ts";

type AuthSessionInfo = AuthSessionResponse["session"];

const SAFE_HTTP_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
export const PAYMENT_WEBHOOK_CSRF_EXEMPT_RE =
  /^\/api\/v1\/webhooks\/payments\/(stripe|alipay|wechat|epay)$/;

export const PUBLIC_CLIENT_ROUTES: ReadonlySet<string> = new Set<string>([
  "POST /api/v1/auth/register",
  "POST /api/v1/auth/login",
  "POST /api/v1/auth/password-reset/request",
  "POST /api/v1/auth/password-reset/confirm",
  "POST /api/v1/auth/verify-email/confirm",
  "GET /api/v1/auth/oauth/providers",
  "GET /api/v1/auth/oauth/:provider/start",
  "GET /api/v1/auth/oauth/:provider/callback",
  "GET /api/v1/currencies",
  "GET /api/v1/invitations/preview",
  "GET /api/v1/models",
  "GET /api/v1/models/:publicId{.+}/endpoints",
  "GET /api/v1/payments/providers",
  "GET /api/v1/plans",
  "GET /api/v1/webhooks/payments/epay",
  "POST /api/v1/webhooks/payments/:provider",
]);

function compileRouteTemplate(template: string): RegExp {
  let pattern = "^";
  let cursor = 0;
  for (const match of template.matchAll(/:([A-Za-z0-9_]+)(?:\{([^}]+)\})?/g)) {
    const index = match.index ?? 0;
    if (index > cursor) {
      pattern += template.slice(cursor, index).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
    pattern += match[2] ? `(?:${match[2]})` : "[^/]+";
    cursor = index + match[0].length;
  }
  if (cursor < template.length) {
    pattern += template.slice(cursor).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`${pattern}$`);
}

const PUBLIC_CLIENT_EXACT_ROUTES = new Set<string>();
const PUBLIC_CLIENT_PATTERN_ROUTES: { readonly method: string; readonly pattern: RegExp }[] = [];
for (const route of PUBLIC_CLIENT_ROUTES) {
  const spaceIdx = route.indexOf(" ");
  const method = route.slice(0, spaceIdx).toUpperCase();
  const pathTemplate = route.slice(spaceIdx + 1);
  if (pathTemplate.includes(":")) {
    PUBLIC_CLIENT_PATTERN_ROUTES.push({ method, pattern: compileRouteTemplate(pathTemplate) });
  } else {
    PUBLIC_CLIENT_EXACT_ROUTES.add(`${method} ${pathTemplate}`);
  }
}

export function isPublicClientRoute(method: string, path: string): boolean {
  const upper = method.toUpperCase();
  if (PUBLIC_CLIENT_EXACT_ROUTES.has(`${upper} ${path}`)) return true;
  for (const entry of PUBLIC_CLIENT_PATTERN_ROUTES) {
    if (entry.method === upper && entry.pattern.test(path)) return true;
  }
  return false;
}

export const PUBLIC_ADMIN_ROUTES: ReadonlySet<string> = new Set<string>([
  "POST /admin/v1/auth/login",
  "GET /admin/v1/quickstart/status",
  "POST /admin/v1/quickstart/bootstrap",
]);

export function isPublicAdminRoute(method: string, path: string): boolean {
  return PUBLIC_ADMIN_ROUTES.has(`${method.toUpperCase()} ${path}`);
}

let dummyPasswordHashPromise: Promise<string> | null = null;

export function getSessionCookieName(audience: SessionAudience, insecureLocalDev: boolean): string {
  const base = audience === "admin" ? "stg_admin_session" : "stg_client_session";
  return insecureLocalDev ? base : `__Host-${base}`;
}

export function getOAuthNonceCookieName(insecureLocalDev: boolean): string {
  return insecureLocalDev ? "stg_oauth_nonce" : "__Host-stg_oauth_nonce";
}

export function formatHostOnlyCookie(
  name: string,
  value: string,
  options: {
    readonly maxAgeSec: number;
    readonly insecureLocalDev: boolean;
    readonly sameSite?: "Lax" | "Strict" | undefined;
  },
): string {
  const sameSite = options.sameSite ?? "Lax";
  const maxAge = Math.max(0, Math.trunc(options.maxAgeSec));
  const secure = options.insecureLocalDev ? "" : "; Secure";
  return `${name}=${value}; Path=/; HttpOnly; SameSite=${sameSite}; Max-Age=${maxAge}${secure}`;
}

export function clearHostOnlyCookie(name: string, insecureLocalDev: boolean): string {
  const secure = insecureLocalDev ? "" : "; Secure";
  return `${name}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT${secure}`;
}

export function readCookieValue(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  for (const segment of cookieHeader.split(";")) {
    const eqIdx = segment.indexOf("=");
    if (eqIdx <= 0) continue;
    if (segment.slice(0, eqIdx).trim() === name) {
      const value = segment.slice(eqIdx + 1).trim();
      return value.length > 0 ? value : null;
    }
  }
  return null;
}

export function appendSetCookie(c: Context, cookie: string): void {
  c.header("Set-Cookie", cookie, { append: true });
}

export function generateOpaqueToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

export function hashSessionToken(rawToken: string, keyPepper: string): string {
  return verifier(rawToken, keyPepper);
}

export function generateApiKey(): { secretKey: string; keyPrefix: string } {
  const secretKey = `sk_live_${randomBytes(32).toString("base64url")}`;
  return { secretKey, keyPrefix: secretKey.slice(0, 14) };
}

export function hashApiKey(rawKey: string, keyPepper: string): string {
  return verifier(rawKey, keyPepper);
}

export function maskSecret(secret: string): string {
  const trimmed = secret.trim();
  if (trimmed.length <= 8) return "***";
  return `${trimmed.slice(0, 4)}***${trimmed.slice(-4)}`;
}

export function hashPassword(password: string): Promise<string> {
  return Bun.password.hash(password, { algorithm: "argon2id", memoryCost: 19_456, timeCost: 2 });
}

export function verifyPassword(password: string, hash: string): Promise<boolean> {
  return Bun.password.verify(password, hash);
}

export function getDummyPasswordHash(): Promise<string> {
  if (!dummyPasswordHashPromise) {
    dummyPasswordHashPromise = hashPassword("stg-dummy-password-timing-guard");
  }
  return dummyPasswordHashPromise;
}

export async function revokePriorSessionCookie(input: {
  readonly sql: SQL;
  readonly config: ConsoleConfig;
  readonly audience: SessionAudience;
  readonly cookieHeader: string | undefined;
}): Promise<void> {
  const cookieName = getSessionCookieName(input.audience, input.config.insecureLocalDev);
  const rawToken = readCookieValue(input.cookieHeader, cookieName);
  if (!rawToken) return;
  const tokenHash = hashSessionToken(rawToken, input.config.keyPepper);
  await input.sql`
    DELETE FROM public.sessions
    WHERE token_hash = ${tokenHash} AND audience = ${input.audience}
  `;
}

export type CsrfCheckResult =
  { readonly allowed: true } | { readonly allowed: false; readonly reason: string };

export function evaluateCsrfRequest(input: {
  readonly method: string;
  readonly path: string;
  readonly originHeader: string | undefined;
  readonly secFetchSiteHeader: string | undefined;
  readonly allowedOrigins: ReadonlySet<string>;
  readonly exemptPathPrefixes?: readonly string[] | undefined;
  readonly exemptPathPatterns?: readonly RegExp[] | undefined;
}): CsrfCheckResult {
  if (SAFE_HTTP_METHODS.has(input.method.toUpperCase())) return { allowed: true };
  if (
    input.exemptPathPatterns?.some((pattern) => pattern.test(input.path)) ||
    input.exemptPathPrefixes?.some((prefix) => input.path.startsWith(prefix))
  ) {
    return { allowed: true };
  }
  if (input.secFetchSiteHeader?.trim().toLowerCase() === "cross-site") {
    return { allowed: false, reason: "Cross-site mutation rejected by Sec-Fetch-Site" };
  }
  const rawOrigin = input.originHeader?.trim();
  if (!rawOrigin || rawOrigin === "null") {
    return { allowed: false, reason: "Missing or null Origin header" };
  }
  let parsedOrigin: string;
  try {
    parsedOrigin = new URL(rawOrigin).origin;
  } catch {
    return { allowed: false, reason: "Malformed Origin header" };
  }
  if (parsedOrigin !== rawOrigin) {
    return { allowed: false, reason: "Origin header contains extraneous path or components" };
  }
  if (!input.allowedOrigins.has(parsedOrigin)) {
    return { allowed: false, reason: "Origin is not permitted for this listener" };
  }
  return { allowed: true };
}

export function createCsrfMiddleware(options: {
  readonly allowedOrigins: readonly string[];
  readonly exemptPathPrefixes?: readonly string[] | undefined;
  readonly exemptPathPatterns?: readonly RegExp[] | undefined;
}): MiddlewareHandler<ConsoleEnv> {
  const allowedSet = new Set(options.allowedOrigins);
  return async (c, next) => {
    const verdict = evaluateCsrfRequest({
      method: c.req.method,
      path: c.req.path,
      originHeader: c.req.header("origin"),
      secFetchSiteHeader: c.req.header("sec-fetch-site"),
      allowedOrigins: allowedSet,
      exemptPathPrefixes: options.exemptPathPrefixes,
      exemptPathPatterns: options.exemptPathPatterns,
    });
    if (!verdict.allowed) return errorJson(c, 403, "csrf_forbidden", verdict.reason);
    await next();
  };
}

type SessionLookupRow = {
  session_id: string;
  audience: SessionAudience;
  expires_at: string;
  expired: boolean;
  session_created_at: string;
  user_id: string;
  email: string;
  email_verified: boolean;
  name: string;
  avatar_url: string | null;
  role: UserRole;
  disabled: boolean;
  user_created_at: string;
};

export async function resolveSessionFromRequest(input: {
  readonly db: SQL;
  readonly config: ConsoleConfig;
  readonly audience: SessionAudience;
  readonly cookieHeader: string | undefined;
}): Promise<
  | { readonly ok: true; readonly auth: AuthContext }
  | {
      readonly ok: false;
      readonly status: 401 | 403;
      readonly code: string;
      readonly message: string;
    }
> {
  const cookieName = getSessionCookieName(input.audience, input.config.insecureLocalDev);
  const rawToken = readCookieValue(input.cookieHeader, cookieName);
  if (!rawToken) {
    return { ok: false, status: 401, code: "unauthorized", message: "Authentication required" };
  }
  const tokenHash = hashSessionToken(rawToken, input.config.keyPepper);
  const [row] = await input.db<SessionLookupRow[]>`
    SELECT
      s.id AS session_id,
      s.audience,
      to_char(s.expires_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS expires_at,
      (s.expires_at <= now()) AS expired,
      to_char(s.created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS session_created_at,
      u.id AS user_id,
      u.email,
      u.email_verified,
      u.name,
      u.avatar_url,
      u.role,
      u.disabled,
      to_char(u.created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS user_created_at
    FROM public.sessions s
    JOIN public.users u ON u.id = s.user_id
    WHERE s.token_hash = ${tokenHash}
      AND s.audience = ${input.audience}
  `;
  if (!row || row.expired) {
    return { ok: false, status: 401, code: "unauthorized", message: "Invalid or expired session" };
  }
  if (row.disabled) {
    return {
      ok: false,
      status: 403,
      code: "account_disabled",
      message: "User account is disabled",
    };
  }
  if (input.audience === "admin" && row.role !== "SUPER_ADMIN") {
    return {
      ok: false,
      status: 403,
      code: "forbidden",
      message: "Super administrator privileges required",
    };
  }
  const user: AuthUserView = {
    id: row.user_id,
    email: row.email,
    email_verified: row.email_verified,
    name: row.name,
    avatar_url: row.avatar_url,
    role: row.role,
    disabled: row.disabled,
    created_at: row.user_created_at,
  };
  const session: AuthSessionInfo = {
    id: row.session_id,
    audience: row.audience,
    expires_at: row.expires_at,
    created_at: row.session_created_at,
  };
  return { ok: true, auth: { user, session } };
}

export function createSessionMiddleware(
  db: SQL,
  config: ConsoleConfig,
  audience: SessionAudience,
): MiddlewareHandler<ConsoleEnv> {
  return async (c, next) => {
    const existing = c.get("auth");
    if (existing && existing.session.audience === audience) {
      await next();
      return;
    }
    const resolved = await resolveSessionFromRequest({
      db,
      config,
      audience,
      cookieHeader: c.req.header("cookie"),
    });
    if (!resolved.ok) return errorJson(c, resolved.status, resolved.code, resolved.message);
    c.set("auth", resolved.auth);
    await next();
  };
}

export type SessionInsertResult = {
  readonly session: AuthSessionInfo;
  readonly cookieHeader: string;
};

export async function createSessionRecord(input: {
  readonly sql: SQL;
  readonly config: ConsoleConfig;
  readonly userId: string;
  readonly audience: SessionAudience;
  readonly ip: string | null;
  readonly userAgent: string | null;
}): Promise<SessionInsertResult> {
  const rawToken = generateOpaqueToken(32);
  const tokenHash = hashSessionToken(rawToken, input.config.keyPepper);
  const expiresAt = new Date(Date.now() + input.config.sessionTtlSec * 1000).toISOString();
  const [row] = await input.sql<
    { id: string; audience: SessionAudience; expires_at: string; created_at: string }[]
  >`
    INSERT INTO public.sessions (user_id, audience, token_hash, expires_at, ip, user_agent)
    VALUES (
      ${input.userId}::uuid,
      ${input.audience},
      ${tokenHash},
      ${expiresAt}::timestamptz,
      ${input.ip},
      ${input.userAgent}
    )
    RETURNING
      id,
      audience,
      to_char(expires_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS expires_at,
      to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
  `;
  const cookieName = getSessionCookieName(input.audience, input.config.insecureLocalDev);
  const cookieHeader = formatHostOnlyCookie(cookieName, rawToken, {
    maxAgeSec: input.config.sessionTtlSec,
    insecureLocalDev: input.config.insecureLocalDev,
  });
  return { session: row!, cookieHeader };
}
