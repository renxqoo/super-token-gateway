import type { PublicCors } from "./public-cors.ts";
import type { Context, Hono, MiddlewareHandler } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { Operation } from "@gateway/ai/values";
import {
  formatProtocolError,
  parseGeminiActionPath,
  parseGeminiCountTokensModel,
} from "@gateway/ai";
import { geminiModelRoutePrefixes, publicInferencePaths } from "@gateway/contracts";
import {
  handleCancelAsyncTask,
  handleGetAsyncTask,
  handleListAsyncTasks,
  type AsyncTaskHandlerDeps,
} from "./async-tasks.ts";
import { requiresConsoleAdmission } from "./console-admission.ts";
import {
  createPublicRequestLogging,
  publicRequestLog,
  type PublicRequestLogRoute,
} from "./inference-request-log.ts";
import type { InferenceContext, ProxyDependencies } from "./inference/types.ts";
import { authenticateRequest, peerOf } from "./inference/auth.ts";
import { handleGeminiCountTokens } from "./public-metadata.ts";
import type { createPublicIngress } from "./public-ingress.ts";
import { registerPublicRequestSocket, type PublicRequestSocket } from "./public-request-socket.ts";
import { handleInferenceRequest } from "./proxy.ts";

class FastInferenceContext implements InferenceContext {
  readonly req = this;
  constructor(readonly raw: Request) {}
  query(name: string) {
    return new URL(this.raw.url).searchParams.get(name) ?? undefined;
  }
  json(data: unknown, status?: ContentfulStatusCode, headers?: Record<string, string>) {
    return new Response(JSON.stringify(data), {
      status: status ?? 200,
      headers: {
        "content-type": "application/json; charset=UTF-8",
        ...headers,
      },
    });
  }
}

const staticInferenceRoutes = new Map(
  (Object.entries(publicInferencePaths) as [Exclude<Operation, "gemini">, string][]).map(
    ([operation, path]) => [path, operation],
  ),
);
function isGeminiModelRoute(pathname: string): boolean {
  return geminiModelRoutePrefixes.some(
    (prefix) => pathname.length > prefix.length && pathname.startsWith(prefix),
  );
}

const publicMetadataOperations = new Map([
  ["/v1/models", "model_catalog"],
  ["/v1/key", "api_key"],
  ["/v1/auth/key", "api_key"],
  ["/v1/credits", "credits"],
  ["/v1/generation", "generation_lookup"],
]);

const httpMethods = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);
const publicPathSegments = new Set(
  [
    ...staticInferenceRoutes.keys(),
    ...publicMetadataOperations.keys(),
    ...geminiModelRoutePrefixes,
    "/v1/messages/count_tokens",
    "/v1/responses/input_tokens",
    "/v1/generations",
    "/livez",
    "/readyz",
    "/metrics",
    "/api",
    "/favicon.ico",
    "/robots.txt",
  ].flatMap((path) => path.split("/")),
);

function httpPathSummary(pathname: string) {
  const parts = pathname.split("/", 14);
  const path = parts
    .slice(0, 13)
    .map((part) => (publicPathSegments.has(part) ? part : ":redacted"));
  if (parts.length > 13) path.push("…");
  return path.join("/");
}

const httpClients: [RegExp, string][] = [
  [/^curl\//i, "curl"],
  [/^wget\//i, "Wget"],
  [/^PostmanRuntime\//i, "Postman"],
  [/^python-requests\//i, "Python Requests"],
  [/^python-httpx\//i, "HTTPX"],
  [/^Go-http-client\//i, "Go"],
  [/^Bun\//i, "Bun"],
  [/^(node|undici)(?:\/|$)/i, "Node.js"],
  [/^OpenAI\//i, "OpenAI SDK"],
  [/^Anthropic\//i, "Anthropic SDK"],
  [/^codex(?:_cli_rs)?\//i, "Codex"],
  [/\bEdg(?:A|iOS)?\//i, "Edge"],
  [/\b(?:Firefox|FxiOS)\//i, "Firefox"],
  [/\b(?:Chrome|CriOS)\//i, "Chrome"],
  [/\bSafari\//i, "Safari"],
];

function httpClientSummary(request: Request) {
  const agent = request.headers.get("user-agent")?.slice(0, 512).trim();
  if (!agent) return null;
  return httpClients.find(([pattern]) => pattern.test(agent))?.[1] ?? "Other";
}

function publicRequestLogRoute(request: Request, pathname: string): PublicRequestLogRoute {
  if (pathname === "/livez" || pathname === "/readyz" || pathname === "/metrics") {
    return { operation: pathname.slice(1), protocol: "chat", probe: true };
  }
  if (request.method === "OPTIONS") return { operation: "cors_preflight", protocol: "chat" };
  if (request.method === "POST") {
    const operation = staticInferenceRoutes.get(pathname);
    if (operation) return { operation, protocol: operation };
    const geminiPrefix = geminiModelRoutePrefixes.find((prefix) => pathname.startsWith(prefix));
    if (geminiPrefix) {
      const count = parseGeminiCountTokensModel(pathname.slice(geminiPrefix.length));
      return { operation: count ? "count_tokens" : "gemini", protocol: "gemini" };
    }
    if (pathname === "/v1/messages/count_tokens")
      return { operation: "count_tokens", protocol: "messages" };
    if (pathname === "/v1/responses/input_tokens")
      return { operation: "count_tokens", protocol: "responses" };
  }
  if (
    pathname === publicInferencePaths.videos ||
    pathname.startsWith(`${publicInferencePaths.videos}/`)
  )
    return { operation: "videos", protocol: "videos" };
  const metadataOperation =
    publicMetadataOperations.get(pathname) ??
    (pathname.startsWith("/v1/models/")
      ? "model_catalog"
      : pathname.startsWith("/v1/generations/")
        ? "generation_lookup"
        : undefined);
  if (metadataOperation) return { operation: metadataOperation, protocol: "chat" };
  return {
    operation: "gateway_http",
    protocol: "chat",
    gatewayHttp: {
      method: httpMethods.has(request.method) ? request.method : "OTHER",
      path: httpPathSummary(pathname),
      client: httpClientSummary(request),
    },
  };
}

export function publicRequestLogMiddleware(
  logRequest: ReturnType<typeof createPublicRequestLogging>,
): MiddlewareHandler {
  return async (c, next) => {
    if (publicRequestLog(c.req.raw)) return next();
    c.res = await logRequest(
      c.req.raw,
      publicRequestLogRoute(c.req.raw, new URL(c.req.url).pathname),
      async () => {
        await next();
        return c.res;
      },
      peerOf(c),
    );
  };
}

export function registerPublicInferenceRoutes(
  publicApp: Hono,
  proxyDeps: ProxyDependencies,
  asyncTaskDeps: AsyncTaskHandlerDeps,
  ingress: ReturnType<typeof createPublicIngress>,
  logRequest: ReturnType<typeof createPublicRequestLogging>,
  cors: PublicCors,
) {
  const { config, snapshot, state: proxyState } = proxyDeps;
  for (const [path, operation] of staticInferenceRoutes) {
    publicApp.post(path, (c) =>
      handleInferenceRequest(c, proxyDeps, operation, undefined, peerOf(c)),
    );
  }
  const videos = publicInferencePaths.videos;
  publicApp.get(videos, (c) => handleListAsyncTasks(c, asyncTaskDeps, peerOf(c)));
  publicApp.get(`${videos}/:taskId`, (c) =>
    handleGetAsyncTask(c, asyncTaskDeps, c.req.param("taskId"), peerOf(c)),
  );
  publicApp.post(`${videos}/:taskId/cancel`, (c) =>
    handleCancelAsyncTask(c, asyncTaskDeps, c.req.param("taskId"), peerOf(c)),
  );
  const handleGeminiRoute = async (c: Context, prefix: string): Promise<Response> => {
    const pathname = new URL(c.req.raw.url).pathname;
    const rawAction = pathname.slice(prefix.length);
    const countTokensModel = parseGeminiCountTokensModel(rawAction);
    if (countTokensModel) {
      return handleGeminiCountTokens(c, proxyDeps, countTokensModel);
    }
    const parsed = parseGeminiActionPath(rawAction);
    if (!parsed) {
      const error = { code: "invalid_request", message: "Invalid Gemini action path" };
      const log = publicRequestLog(c.req.raw);
      if (log) log.error = error;
      const id = log?.id ?? crypto.randomUUID();
      return c.json(formatProtocolError("gemini", 400, error.code, error.message, id), 400, {
        "x-request-id": id,
      });
    }
    return handleInferenceRequest(c, proxyDeps, "gemini", parsed, peerOf(c));
  };
  for (const prefix of geminiModelRoutePrefixes)
    publicApp.post(`${prefix}*`, (c) => handleGeminiRoute(c, prefix));

  return function fetchPublic(
    req: Request,
    env?: string | { peerAddress?: string; getPeerAddress?: () => string | undefined },
    socket?: PublicRequestSocket,
  ): Response | Promise<Response> {
    const pathname = new URL(req.url).pathname;
    const peer = typeof env === "string" ? env : peerOf({ env });
    return logRequest(
      req,
      publicRequestLogRoute(req, pathname),
      () => dispatchPublic(req, pathname, env, socket),
      peer,
    );
  };

  function dispatchPublic(
    req: Request,
    pathname: string,
    env?: string | { peerAddress?: string; getPeerAddress?: () => string | undefined },
    socket?: PublicRequestSocket,
  ): Response | Promise<Response> {
    if (pathname === "/livez" || pathname === "/readyz" || pathname === "/metrics") {
      return publicApp.fetch(req, typeof env === "string" ? { peerAddress: env } : env);
    }
    if (socket) registerPublicRequestSocket(req, socket);
    const operation = req.method === "POST" ? staticInferenceRoutes.get(pathname) : undefined;
    const gemini = req.method === "POST" && isGeminiModelRoute(pathname);
    const decorate = (response: Response) => cors?.decorate(req, response) ?? response;
    const fastDispatch = (response: Promise<Response>) =>
      cors ? response.then(decorate) : response;
    const peer = typeof env === "string" ? env : (env?.peerAddress ?? env?.getPeerAddress);
    const requestPeer = config.ingressIp && typeof peer === "function" ? peer() : peer;
    if (operation) {
      const prep = ingress.tryPrepareDeferred(req, operation, requestPeer);
      if (prep.kind === "deny") return decorate(prep.response);
      if (prep.kind === "allow") {
        return fastDispatch(
          handleInferenceRequest(
            new FastInferenceContext(req),
            proxyDeps,
            operation,
            undefined,
            requestPeer,
            { declaredSize: prep.declaredSize },
          ),
        );
      }
      if (prep.kind === "defer" && !snapshot.isDiverged() && snapshot.isFresh()) {
        const ctx = new FastInferenceContext(req);
        try {
          const snap = snapshot.get();
          const auth = authenticateRequest(ctx, snap, config, operation, requestPeer, proxyState);
          if (!requiresConsoleAdmission(auth.billingAccount)) {
            return fastDispatch(
              handleInferenceRequest(ctx, proxyDeps, operation, undefined, requestPeer, {
                preAuth: { snap, key: auth.key, billingAccount: auth.billingAccount },
                declaredSize: prep.declaredSize,
                deferredIngress: ingress.activateDeferred(prep.ip),
              }),
            );
          }
        } catch {
          void 0;
        }
      }
    }
    const denial = ingress.admit(req, operation ?? (gemini ? "gemini" : "chat"), requestPeer);
    const dispatch = () =>
      operation
        ? fastDispatch(
            handleInferenceRequest(
              new FastInferenceContext(req),
              proxyDeps,
              operation,
              undefined,
              requestPeer,
              undefined,
            ),
          )
        : publicApp.fetch(
            req,
            typeof requestPeer === "string"
              ? { peerAddress: requestPeer }
              : typeof env === "string"
                ? { peerAddress: env }
                : env,
          );
    return denial instanceof Promise
      ? denial.then((response) => (response ? decorate(response) : dispatch()))
      : denial
        ? decorate(denial)
        : dispatch();
  }
}
