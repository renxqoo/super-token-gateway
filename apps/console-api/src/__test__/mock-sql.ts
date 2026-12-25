import { createMemoryQuotaGuard } from "@gateway/billing";
import type { SQL } from "bun";
import { createConsoleApps, type ConsoleAppsInstance } from "../app.ts";
import { loadConsoleConfig } from "../config.ts";
import type { AuthRateLimiter } from "../security.ts";

export type MockSqlHandler = (
  query: string,
  values: unknown[],
  meta: { readonly isUnsafe: boolean; readonly inTx: boolean },
) => unknown[] | Promise<unknown[]>;

export function createMockSql(handler: MockSqlHandler): SQL {
  const buildCallable = (inTx: boolean) => {
    const fn = async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const normalized = strings.join("?").replace(/\s+/g, " ").trim();
      return handler(normalized, values, { isUnsafe: false, inTx });
    };
    return Object.assign(fn, {
      unsafe: async (query: string, params: unknown[] = []) => {
        const normalized = query.replace(/\s+/g, " ").trim();
        return handler(normalized, params, { isUnsafe: true, inTx });
      },
      begin: async (_iso: string, cb: (tx: SQL) => Promise<unknown>) =>
        cb(buildCallable(true) as unknown as SQL),
      json: (v: unknown) => v,
      array: (values: unknown[]) => values,
      close: async () => undefined,
    });
  };
  return buildCallable(false) as unknown as SQL;
}

export const TEST_CLIENT_ORIGIN = "http://localhost:5174";
export const TEST_ADMIN_ORIGIN = "http://localhost:5173";
export const TEST_KEY_PEPPER = "v6-field-trial-test-pepper";
export const TEST_ENCRYPTION_KEYS =
  "v1:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

export function createTestConsoleApps(
  db: SQL,
  options?: {
    readonly authRateLimiter?: AuthRateLimiter | undefined;
    readonly extraEnv?: Record<string, string> | undefined;
  },
): ConsoleAppsInstance {
  const config = loadConsoleConfig({
    DATABASE_URL: "postgres://u:p@127.0.0.1:5432/db",
    KEY_PEPPER: TEST_KEY_PEPPER,
    ENCRYPTION_KEYS: TEST_ENCRYPTION_KEYS,
    CLIENT_ORIGIN: TEST_CLIENT_ORIGIN,
    ADMIN_ORIGIN: TEST_ADMIN_ORIGIN,
    INSECURE_LOCAL_DEV: "true",
    GATEWAY_BASE_URL: "http://127.0.0.1:8080",
    ...options?.extraEnv,
  });
  return createConsoleApps({
    config,
    db,
    quotaGuard: createMemoryQuotaGuard(),
    authRateLimiter: options?.authRateLimiter,
  });
}

export function makeSessionRow(input: {
  readonly userId: string;
  readonly email: string;
  readonly emailVerified?: boolean;
  readonly name?: string;
  readonly audience: "client" | "admin";
  readonly role?: "USER" | "SUPER_ADMIN";
}) {
  return {
    session_id: "01960000-0000-7000-8000-000000000099",
    audience: input.audience,
    expires_at: "2099-01-01T00:00:00.000Z",
    expired: false,
    session_created_at: "2026-12-24T00:00:00.000Z",
    user_id: input.userId,
    email: input.email,
    email_verified: input.emailVerified ?? true,
    name: input.name ?? "Tester",
    avatar_url: null,
    role: input.role ?? (input.audience === "admin" ? "SUPER_ADMIN" : "USER"),
    disabled: false,
    user_created_at: "2026-12-24T00:00:00.000Z",
  };
}
