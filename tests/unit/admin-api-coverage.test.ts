import { expect, test } from "bun:test";
import { createConsoleApps, loadConsoleConfig } from "@gateway/console-api";

const placeholder = "00000000-0000-4000-8000-000000000000";
const adminPrefix = "/admin/v1";

type ApiFn = (...args: unknown[]) => unknown;
type ApiModule = Record<string, ApiFn>;
type SessionStore = {
  getState(): {
    setSession(session: Record<string, unknown>): void;
    reset(): void;
  };
};

async function importFrontend<T>(path: string) {
  const url = new URL(`../../apps/front-admin/src/${path}`, import.meta.url);
  return (await import(url.href)) as T;
}

async function adminEndpoints() {
  const instance = createConsoleApps({
    config: loadConsoleConfig({
      DATABASE_URL: "postgres://127.0.0.1:5432/console_route_listing",
      KEY_PEPPER: "route-listing-pepper-000000000000000000000000",
      ENCRYPTION_KEY: `v1:${"11".repeat(32)}`,
      CLIENT_ORIGIN: "http://127.0.0.1:8092",
      ADMIN_ORIGIN: "http://127.0.0.1:8093",
    }),
  });
  try {
    return new Set(
      instance.adminApp.routes
        .filter(({ method, path }) => method !== "ALL" && path.startsWith(adminPrefix))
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
      return pathname === `${adminPrefix}/auth/me`
        ? Response.json({ error: { code: "unauthorized", message: "expired" } }, { status: 401 })
        : Response.json({});
    },
  });
  const previousOrigin = process.env.VITE_ADMIN_API_ORIGIN;
  process.env.VITE_ADMIN_API_ORIGIN = server.url.origin;
  try {
    const { useAuthStore } = await importFrontend<{ useAuthStore: SessionStore }>(
      "stores/auth-store.ts",
    );
    useAuthStore.getState().setSession({
      user: {
        id: placeholder,
        email: "admin@example.test",
        email_verified: true,
        name: "Admin",
        avatar_url: null,
        role: "SUPER_ADMIN",
        disabled: false,
        created_at: "2026-01-01T00:00:00.000Z",
      },
      session: {
        id: placeholder,
        audience: "admin",
        expires_at: "2026-01-08T00:00:00.000Z",
        created_at: "2026-01-01T00:00:00.000Z",
      },
    });
    const modules = await importFrontend<Record<string, ApiModule>>("api/index.ts");
    for (const api of Object.values(modules)) {
      for (const [name, call] of Object.entries(api)) {
        const args =
          name === "runPlayground"
            ? [
                {
                  protocol: "chat",
                  model: "fixture",
                  api_key: "sk_local",
                  stream: false,
                  body: {},
                },
                new AbortController().signal,
              ]
            : [placeholder, placeholder, placeholder];
        try {
          await Promise.resolve(call(...args));
        } catch {}
      }
    }
    useAuthStore.getState().reset();
  } finally {
    if (previousOrigin === undefined) delete process.env.VITE_ADMIN_API_ORIGIN;
    else process.env.VITE_ADMIN_API_ORIGIN = previousOrigin;
    await server.stop(true);
  }
  return requested;
}

test("the admin frontend calls every Console admin endpoint and no unknown endpoint", async () => {
  const backend = await adminEndpoints();
  const frontend = await frontendEndpoints();

  expect(backend.size).toBeGreaterThan(0);
  expect([...frontend].sort()).toEqual([...backend].sort());
});
