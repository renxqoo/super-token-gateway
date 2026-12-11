import { expect, test } from "bun:test";
import { createConsoleRuntime, loadConsoleConfigFromEnv } from "@gateway/console-api";

const placeholder = "00000000-0000-4000-8000-000000000000";
const adminPrefix = "/admin/v1";

type ApiModule = Record<string, (...args: unknown[]) => Promise<unknown>>;
type SessionStore = {
  getState(): { setSession(session: Record<string, unknown>): void };
};

async function importFrontend<T>(path: string) {
  const url = new URL(`../../apps/front-admin/src/${path}`, import.meta.url);
  return (await import(url.href)) as T;
}

function adminEndpoints() {
  const { adminApp } = createConsoleRuntime({
    config: loadConsoleConfigFromEnv({
      CONSOLE_DATABASE_URL: "postgres://localhost/console_route_listing",
      OUTBOX_WEBHOOK_TOKEN: "route-listing-webhook-token-000000000000",
      GATEWAY_CATALOG_TOKEN: "catalog",
      GATEWAY_SECURITY_TOKEN: "security",
      GATEWAY_FINANCE_TOKEN: "finance",
      GATEWAY_AUDITOR_TOKEN: "auditor",
      GATEWAY_OPS_TOKEN: "ops",
      GATEWAY_EVENTS_TOKEN: "events",
    }),
  });
  return new Set(
    adminApp.routes
      .filter(({ method, path }) => method !== "ALL" && path.startsWith(adminPrefix))
      .map(({ method, path }) => `${method} ${path.replaceAll(/:\w+(?:\{[^}]+\})?/g, ":param")}`),
  );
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
      accessToken: "expired-access-token",
      refreshToken: "refresh-token",
      user: { id: placeholder, email: "a@b.test", display_name: "A", is_platform_admin: true },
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
            : [
                placeholder,
                placeholder,
                name === "getProviderBalance" ? new AbortController().signal : placeholder,
              ];
        await call(...args).catch(() => undefined);
      }
    }
  } finally {
    if (previousOrigin === undefined) delete process.env.VITE_ADMIN_API_ORIGIN;
    else process.env.VITE_ADMIN_API_ORIGIN = previousOrigin;
    await server.stop(true);
  }
  return requested;
}

test("the admin frontend calls every Console admin endpoint and no unknown endpoint", async () => {
  const backend = adminEndpoints();
  const frontend = await frontendEndpoints();

  expect(backend.size).toBeGreaterThan(0);
  expect([...frontend].sort()).toEqual([...backend].sort());
});
