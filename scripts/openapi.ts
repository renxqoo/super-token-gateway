import { fileURLToPath } from "node:url";
import { createMemoryQuotaGuard } from "@gateway/billing";
import { geminiModelRoutePrefixes, publicInferencePaths } from "@gateway/contracts";
import { createDbPool, SCHEMA_VERSION } from "@gateway/db";
import {
  createConsoleApps,
  loadConsoleConfig,
  PUBLIC_ADMIN_ROUTES,
  PUBLIC_CLIENT_ROUTES,
} from "../apps/console-api/src/index.ts";
import { createGatewayApp, loadGatewayConfig } from "../apps/gateway/src/index.ts";

type SurfaceName = "gateway" | "client" | "admin";

const DUMMY_DATABASE_URL = "postgres://openapi@127.0.0.1:1/openapi";
const DUMMY_ENCRYPTION_KEYS = `v1:${"0".repeat(64)}`;
const DUMMY_KEY_PEPPER = "openapi-generation-only";

const db = createDbPool(DUMMY_DATABASE_URL, "console", { max: 1 });
const quotaGuard = createMemoryQuotaGuard();

const gateway = createGatewayApp({
  db,
  quotaGuard,
  config: loadGatewayConfig({
    DATABASE_URL: DUMMY_DATABASE_URL,
    ENCRYPTION_KEYS: DUMMY_ENCRYPTION_KEYS,
    KEY_PEPPER: DUMMY_KEY_PEPPER,
  }),
});

const consoleApps = createConsoleApps({
  db,
  quotaGuard,
  config: loadConsoleConfig({
    DATABASE_URL: DUMMY_DATABASE_URL,
    ENCRYPTION_KEYS: DUMMY_ENCRYPTION_KEYS,
    KEY_PEPPER: DUMMY_KEY_PEPPER,
    CLIENT_ORIGIN: "https://app.example.com",
    ADMIN_ORIGIN: "https://admin.example.com",
  }),
});

const jsonObject = { type: "object", additionalProperties: true };
const errorSchema = {
  type: "object",
  required: ["error"],
  properties: {
    error: {
      type: "object",
      required: ["code", "message"],
      properties: { code: { type: "string" }, message: { type: "string" } },
    },
  },
};
const jsonError = {
  description: "API error response",
  content: { "application/json": { schema: errorSchema } },
};

const inferencePathSet = new Set<string>(Object.values(publicInferencePaths));
const multipartPaths = new Set<string>([
  publicInferencePaths.image_edits,
  publicInferencePaths.transcription,
  publicInferencePaths.translation,
  publicInferencePaths.files,
]);
const publicClientRoutes = PUBLIC_CLIENT_ROUTES;
const publicAdminRoutes = PUBLIC_ADMIN_ROUTES;
const bodylessPostPaths = new Set<string>([
  "/api/v1/auth/logout",
  "/admin/v1/auth/logout",
  "/api/v1/auth/verify-email/request",
  "/api/v1/enterprise-applications/:applicationId/cancel",
  "/api/v1/orgs/:orgId/async-tasks/:taskId/cancel",
  "/api/v1/orgs/:orgId/alerts/:ruleId/test",
  "/api/v1/orgs/:orgId/invitations/:invitationId/resend",
  "/api/v1/invitations/:invitationId/accept",
  "/admin/v1/channels/:channelId/circuit/reset",
  "/admin/v1/redeem-codes/:codeId/expire",
  "/admin/v1/mail-jobs/:jobId/retry",
  "/admin/v1/users/:userId/password-reset",
  `${publicInferencePaths.videos}/:taskId/cancel`,
]);
const optionalBodyPostPaths = new Set<string>([
  "/admin/v1/fx-rates/:fxRateId/cancel",
  "/admin/v1/channels/:channelId/test",
  "/admin/v1/channels/:channelId/balance/refresh",
  "/admin/v1/pricing/versions/:versionId/cancel",
  "/admin/v1/pricing/versions/:versionId/retire",
  "/admin/v1/usage-monitor/replay",
  "/admin/v1/subscriptions/:subscriptionId/cancel",
  "/api/v1/orgs/:orgId/subscription/cancel",
  "/admin/v1/orgs/:orgId/ip-allowlist/unlock",
  "/admin/v1/channels/:channelId/discover-models",
]);
const csvPaths = new Set<string>([
  "/admin/v1/charges/export.csv",
  "/admin/v1/invoices/export.csv",
  "/api/v1/orgs/:orgId/usage/export.csv",
  "/api/v1/orgs/:orgId/invoices/export.csv",
]);
const redirectPaths = new Set<string>([
  "/api/v1/auth/oauth/:provider/start",
  "/api/v1/auth/oauth/:provider/callback",
]);

function normalizeOpenApiPath(rawPath: string): string {
  return rawPath.replace(/:([\w]+)(?:\{[^}]+\})?/g, "{$1}");
}

function extractPathParams(rawPath: string): Record<string, unknown>[] {
  const params: Record<string, unknown>[] = [];
  for (const match of rawPath.matchAll(/:([\w]+)(?:\{[^}]+\})?/g)) {
    const name = match[1]!;
    params.push({
      name,
      in: "path",
      required: true,
      schema:
        name.endsWith("Id") && name !== "taskId" && name !== "publicId"
          ? { type: "string", format: "uuid" }
          : { type: "string" },
    });
  }
  return params;
}

function isInferenceRoute(surface: SurfaceName, method: string, path: string): boolean {
  if (surface !== "gateway" || method !== "POST") return false;
  if (inferencePathSet.has(path)) return true;
  return geminiModelRoutePrefixes.some((prefix) => path === `${prefix}:action`);
}

function resolveSecurity(
  surface: SurfaceName,
  method: string,
  path: string,
): Record<string, string[]>[] {
  if (path === "/livez" || path === "/readyz") return [];
  if (path === "/metrics") {
    return surface === "admin" ? [{}, { adminSessionCookie: [] }] : [];
  }
  const routeKey = `${method} ${path}`;
  if (surface === "client") {
    return publicClientRoutes.has(routeKey) ? [] : [{ clientSessionCookie: [] }];
  }
  if (surface === "admin") {
    return publicAdminRoutes.has(routeKey) ? [] : [{ adminSessionCookie: [] }];
  }
  const schemes: Record<string, string[]>[] = [{ apiKeyBearer: [] }];
  if (
    path === publicInferencePaths.messages ||
    path === `${publicInferencePaths.messages}/count_tokens` ||
    path === "/v1/models" ||
    path.startsWith("/v1/models/:id")
  ) {
    schemes.push({ anthropicKey: [] });
  }
  if (
    geminiModelRoutePrefixes.some((prefix) => path.startsWith(prefix)) ||
    path === "/v1/models" ||
    path.startsWith("/v1/models/:id")
  ) {
    schemes.push({ geminiHeaderKey: [] }, { geminiQueryKey: [] });
  }
  return schemes;
}

function buildOperation(
  surface: SurfaceName,
  method: string,
  path: string,
): Record<string, unknown> {
  const inference = isInferenceRoute(surface, method, path);
  const security = resolveSecurity(surface, method, path);
  const parameters = extractPathParams(path);

  const requestContent: Record<string, unknown> = {};
  const omitBody = method === "POST" && bodylessPostPaths.has(path);
  const optionalBody = method === "POST" && optionalBodyPostPaths.has(path);
  if (!omitBody && (method === "POST" || method === "PATCH" || method === "PUT")) {
    if (path === "/api/v1/webhooks/payments/:provider") {
      requestContent["application/json"] = { schema: jsonObject };
      requestContent["application/x-www-form-urlencoded"] = { schema: { type: "string" } };
    } else {
      requestContent["application/json"] = { schema: jsonObject };
      if (multipartPaths.has(path)) {
        requestContent["multipart/form-data"] = { schema: jsonObject };
      }
    }
  }

  let responses: Record<string, unknown>;
  if (redirectPaths.has(path)) {
    responses = {
      "302": { description: "Redirect response" },
      default: jsonError,
    };
  } else if (path === "/metrics") {
    responses = {
      "200": {
        description: "Prometheus metrics exposition",
        content: { "text/plain": { schema: { type: "string" } } },
      },
      default: jsonError,
    };
  } else if (csvPaths.has(path)) {
    responses = {
      "200": {
        description: "CSV export stream",
        content: { "text/csv": { schema: { type: "string" } } },
      },
      default: jsonError,
    };
  } else if (
    path === "/api/v1/webhooks/payments/:provider" ||
    path === "/api/v1/webhooks/payments/epay"
  ) {
    responses = {
      "200": {
        description: "Provider webhook acknowledgement",
        content: {
          "application/json": { schema: jsonObject },
          "text/plain": { schema: { type: "string" } },
        },
      },
      default: jsonError,
    };
  } else {
    const responseContent: Record<string, unknown> = {
      "application/json": { schema: jsonObject },
    };
    if (
      inference ||
      path === "/api/v1/orgs/:orgId/playground/proxy" ||
      path === "/admin/v1/playground/completions"
    ) {
      responseContent["text/event-stream"] = { schema: { type: "string" } };
    }
    responses = {
      "200": { description: "Successful response", content: responseContent },
      ...(path === "/readyz"
        ? { "503": { description: "Dependency unavailable", content: responseContent } }
        : {}),
      ...(path !== "/livez" && path !== "/readyz" ? { default: jsonError } : {}),
    };
  }

  const csrfRequired =
    (surface === "client" || surface === "admin") &&
    method !== "GET" &&
    method !== "HEAD" &&
    method !== "OPTIONS" &&
    !path.startsWith("/api/v1/webhooks/payments/");

  return {
    tags: [surface],
    "x-stg-surface": surface,
    ...(csrfRequired ? { "x-stg-csrf": "strict-origin" } : {}),
    security,
    ...(parameters.length > 0 ? { parameters } : {}),
    ...(Object.keys(requestContent).length > 0
      ? { requestBody: { required: !optionalBody, content: requestContent } }
      : {}),
    responses,
  };
}

const collected = new Map<string, Map<string, Record<string, unknown>>>();

try {
  const surfaces: readonly (readonly [SurfaceName, readonly { method: string; path: string }[]])[] =
    [
      ["gateway", gateway.app.routes],
      ["client", consoleApps.clientApp.routes],
      ["admin", consoleApps.adminApp.routes],
    ];

  for (const [surface, routes] of surfaces) {
    for (const route of routes) {
      const method = route.method.toUpperCase();
      if (method === "ALL" || route.path.endsWith("*")) continue;
      const openapiPath = normalizeOpenApiPath(route.path);
      const methodKey = method.toLowerCase();
      let methods = collected.get(openapiPath);
      if (!methods) {
        methods = new Map<string, Record<string, unknown>>();
        collected.set(openapiPath, methods);
      }
      const existing = methods.get(methodKey);
      if (existing) {
        const prev = existing["x-stg-surfaces"];
        const surfacesList = Array.isArray(prev)
          ? [...new Set([...(prev as string[]), surface])].sort()
          : [...new Set([String(existing["x-stg-surface"]), surface])].sort();
        existing["x-stg-surfaces"] = surfacesList;
        existing.tags = surfacesList;
        const nextSec = resolveSecurity(surface, method, route.path);
        if (nextSec.length > 0) {
          const prevSec = Array.isArray(existing.security)
            ? (existing.security as Record<string, string[]>[])
            : [];
          const merged = new Map<string, Record<string, string[]>>();
          for (const item of prevSec) merged.set(JSON.stringify(item), item);
          for (const item of nextSec) merged.set(JSON.stringify(item), item);
          existing.security = [...merged.values()];
        }
      } else {
        methods.set(methodKey, buildOperation(surface, method, route.path));
      }
    }
  }
} finally {
  await Promise.allSettled([gateway.close(), consoleApps.close(), quotaGuard.close()]);
  await db.close({ timeout: 1 }).catch(() => undefined);
}

const sortedPaths: Record<string, Record<string, unknown>> = {};
for (const path of [...collected.keys()].sort()) {
  const methodMap = collected.get(path)!;
  const sortedMethods: Record<string, unknown> = {};
  for (const method of [...methodMap.keys()].sort()) {
    sortedMethods[method] = methodMap.get(method)!;
  }
  sortedPaths[path] = sortedMethods;
}

const spec = {
  openapi: "3.1.0",
  info: {
    title: "Super Token Gateway v6",
    version: `6.${SCHEMA_VERSION}.0`,
    description:
      "Three-surface commercial gateway API: public inference (gateway :8080), developer portal (client :8092), and operator control plane (admin :8093).",
  },
  paths: sortedPaths,
  components: {
    securitySchemes: {
      apiKeyBearer: { type: "http", scheme: "bearer" },
      anthropicKey: { type: "apiKey", in: "header", name: "x-api-key" },
      geminiHeaderKey: { type: "apiKey", in: "header", name: "x-goog-api-key" },
      geminiQueryKey: { type: "apiKey", in: "query", name: "key" },
      clientSessionCookie: {
        type: "apiKey",
        in: "cookie",
        name: "__Host-stg_client_session",
      },
      adminSessionCookie: {
        type: "apiKey",
        in: "cookie",
        name: "__Host-stg_admin_session",
      },
    },
  },
};

const destination = new URL("../docs/openapi.json", import.meta.url);
const output = `${JSON.stringify(spec, null, 2)}\n`;
if (process.argv.includes("--check")) {
  if (JSON.stringify(await Bun.file(destination).json()) !== JSON.stringify(spec)) {
    throw new Error("OpenAPI is out of date. Run bun run openapi.");
  }
} else {
  await Bun.write(destination, output);
  const format = Bun.spawn([process.execPath, "fmt", "--no-script", fileURLToPath(destination)], {
    stdout: "inherit",
    stderr: "inherit",
  });
  if ((await format.exited) !== 0) throw new Error("OpenAPI formatting failed.");
}
