import { expect, test } from "bun:test";
import { createConsoleApps, loadConsoleConfig } from "@gateway/console-api";

const placeholder = "00000000-0000-4000-8000-000000000000";
const clientPrefix = "/api/v1";

const NON_XHR_CLIENT_ENDPOINTS = [
  "POST /api/v1/webhooks/payments/:param",
  "GET /api/v1/webhooks/payments/epay",
  "GET /api/v1/auth/oauth/:param/start",
  "GET /api/v1/auth/oauth/:param/callback",
] as const;

type ApiFn = (...args: unknown[]) => unknown;
type ApiModule = Record<string, ApiFn>;
type SessionStore = {
  getState(): {
    setSession(session: Record<string, unknown>): void;
    reset(): void;
  };
};

async function importFrontend<T>(path: string) {
  const url = new URL(`../../apps/front-client/src/${path}`, import.meta.url);
  return (await import(url.href)) as T;
}

async function clientEndpoints() {
  const instance = createConsoleApps({
    config: loadConsoleConfig({
      DATABASE_URL: "postgres://127.0.0.1:5432/console_route_listing",
      KEY_PEPPER: "route-listing-pepper-000000000000000000000000",
      ENCRYPTION_KEY: `v1:${"22".repeat(32)}`,
      CLIENT_ORIGIN: "http://127.0.0.1:8092",
      ADMIN_ORIGIN: "http://127.0.0.1:8093",
    }),
  });
  try {
    return new Set(
      instance.clientApp.routes
        .filter(({ method, path }) => method !== "ALL" && path.startsWith(clientPrefix))
        .map(({ method, path }) => `${method} ${path.replaceAll(/:\w+(?:\{[^}]+\})?/g, ":param")}`),
    );
  } finally {
    await instance.close();
  }
}

async function frontendEndpoints() {
  const requested = new Set<string>();
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const { pathname } = new URL(request.url);
      requested.add(`${request.method} ${pathname.replaceAll(placeholder, ":param")}`);
      return pathname === `${clientPrefix}/auth/me`
        ? Response.json({ error: { code: "unauthorized", message: "expired" } }, { status: 401 })
        : Response.json({});
    },
  });
  const previousOrigin = process.env.VITE_CLIENT_API_ORIGIN;
  process.env.VITE_CLIENT_API_ORIGIN = server.url.origin;
  try {
    const { useAuthStore } = await importFrontend<{ useAuthStore: SessionStore }>(
      "stores/auth-store.ts",
    );
    useAuthStore.getState().setSession({
      user: {
        id: placeholder,
        email: "dev@example.test",
        email_verified: true,
        name: "Dev",
        avatar_url: null,
        role: "USER",
        disabled: false,
        created_at: "2026-01-01T00:00:00.000Z",
      },
      session: {
        id: placeholder,
        audience: "client",
        expires_at: "2026-01-08T00:00:00.000Z",
        created_at: "2026-01-01T00:00:00.000Z",
      },
      oauthAccounts: [],
    });
    const modules = await importFrontend<Record<string, ApiModule>>("api/index.ts");
    for (const api of Object.values(modules)) {
      for (const [name, call] of Object.entries(api)) {
        const args =
          name === "invokePlayground"
            ? [
                placeholder,
                { protocol: "chat", model: "fixture", stream: false, body: {} },
                new AbortController().signal,
              ]
            : name === "oauthStartUrl"
              ? ["github"]
              : [placeholder, placeholder, placeholder];
        try {
          await Promise.resolve(call(...args));
        } catch {}
      }
    }
    useAuthStore.getState().reset();
  } finally {
    if (previousOrigin === undefined) delete process.env.VITE_CLIENT_API_ORIGIN;
    else process.env.VITE_CLIENT_API_ORIGIN = previousOrigin;
    await server.stop(true);
  }
  return requested;
}

test("the client frontend calls every Console client endpoint and no unknown endpoint", async () => {
  const backend = await clientEndpoints();
  for (const excluded of NON_XHR_CLIENT_ENDPOINTS) {
    expect(backend.delete(excluded), `expected backend route ${excluded}`).toBe(true);
  }
  const frontend = await frontendEndpoints();

  expect(backend.size).toBeGreaterThan(0);
  expect([...frontend].sort()).toEqual([...backend].sort());
});
