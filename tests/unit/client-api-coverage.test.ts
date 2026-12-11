import { expect, test } from "bun:test";
import { createConsoleRuntime, loadConsoleConfigFromEnv } from "@gateway/console-api";

const placeholder = "00000000-0000-4000-8000-000000000000";
const clientPrefix = "/api/v1";

type ApiModule = Record<string, (...args: unknown[]) => Promise<unknown>>;
type SessionStore = {
  getState(): { setSession(session: Record<string, unknown>): void };
};

async function importFrontend<T>(path: string) {
  const url = new URL(`../../apps/front-client/src/${path}`, import.meta.url);
  return (await import(url.href)) as T;
}

function clientEndpoints() {
  const { clientApp } = createConsoleRuntime({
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
    clientApp.routes
      .filter(({ method, path }) => method !== "ALL" && path.startsWith(clientPrefix))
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
      loginId: placeholder,
      accessToken: "expired-access-token",
      refreshToken: "refresh-token",
      user: {
        id: placeholder,
        email: "dev@example.test",
        display_name: "Dev",
        is_platform_admin: false,
      },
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
            : [placeholder, placeholder, placeholder];
        await call(...args).catch(() => undefined);
      }
    }
  } finally {
    if (previousOrigin === undefined) delete process.env.VITE_CLIENT_API_ORIGIN;
    else process.env.VITE_CLIENT_API_ORIGIN = previousOrigin;
    await server.stop(true);
  }
  return requested;
}

test("the client frontend calls every Console client endpoint and no unknown endpoint", async () => {
  const backend = clientEndpoints();
  backend.delete("POST /api/v1/integrations/upstream-reconciliation/:param");
  const frontend = await frontendEndpoints();

  expect(backend.size).toBeGreaterThan(0);
  expect([...frontend].sort()).toEqual([...backend].sort());
});
