import type { PublicCors } from "./public-cors.ts";
import type { Context, Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { Operation } from "@gateway/ai/values";
import { formatProtocolError } from "@gateway/ai";
import { geminiModelRoutePrefixes, publicInferencePaths } from "@gateway/contracts";
import {
  handleCancelAsyncTask,
  handleGetAsyncTask,
  handleListAsyncTasks,
  type AsyncTaskHandlerDeps,
} from "./async-tasks.ts";
import { requiresConsoleAdmission } from "./console-admission.ts";
import { recordIngressRejection, type RecordInferenceRequest } from "./inference-request-log.ts";
import type { InferenceContext, ProxyDependencies } from "./inference/types.ts";
import { authenticateRequest, peerOf } from "./inference/auth.ts";
import { parseGeminiActionPath, parseGeminiCountTokensModel } from "./inference/http.ts";
import { handleGeminiCountTokens } from "./public-metadata.ts";
import { getIngressDenial, type createPublicIngress } from "./public-ingress.ts";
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

export function registerPublicInferenceRoutes(
  publicApp: Hono,
  proxyDeps: ProxyDependencies,
  asyncTaskDeps: AsyncTaskHandlerDeps,
  ingress: ReturnType<typeof createPublicIngress>,
  record: RecordInferenceRequest,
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
  const geminiIngressStarts = new WeakMap<Request, number>();
  const handleGeminiRoute = (c: Context, prefix: string) => {
    const started = geminiIngressStarts.get(c.req.raw) ?? performance.now();
    const pathname = new URL(c.req.raw.url).pathname;
    const rawAction = pathname.slice(prefix.length);
    const countTokensModel = parseGeminiCountTokensModel(rawAction);
    if (countTokensModel) {
      return handleGeminiCountTokens(c, proxyDeps, countTokensModel);
    }
    const parsed = parseGeminiActionPath(rawAction);
    if (!parsed) {
      const error = { code: "invalid_request", message: "Invalid Gemini action path" };
      const id = crypto.randomUUID();
      return recordIngressRejection(
        record,
        "gemini",
        started,
        c.json(formatProtocolError("gemini", 400, error.code, error.message, id), 400, {
          "x-request-id": id,
        }),
        error,
      );
    }
    return handleInferenceRequest(c, proxyDeps, "gemini", parsed, peerOf(c), undefined, started);
  };
  for (const prefix of geminiModelRoutePrefixes)
    publicApp.post(`${prefix}*`, (c) => handleGeminiRoute(c, prefix));

  return function fetchPublic(
    req: Request,
    env?: string | { peerAddress?: string; getPeerAddress?: () => string | undefined },
    socket?: PublicRequestSocket,
  ): Response | Promise<Response> {
    const url = req.url;
    const scheme = url.indexOf("://");
    const pathStart = scheme === -1 ? 0 : url.indexOf("/", scheme + 3);
    if (pathStart === -1)
      return publicApp.fetch(req, typeof env === "string" ? { peerAddress: env } : env);
    const queryStart = url.indexOf("?", pathStart);
    const pathname = queryStart === -1 ? url.slice(pathStart) : url.slice(pathStart, queryStart);
    if (pathname === "/livez" || pathname === "/readyz" || pathname === "/metrics") {
      return publicApp.fetch(req, typeof env === "string" ? { peerAddress: env } : env);
    }
    if (socket) registerPublicRequestSocket(req, socket);
    const operation = req.method === "POST" ? staticInferenceRoutes.get(pathname) : undefined;
    const gemini = req.method === "POST" && isGeminiModelRoute(pathname);
    const logOperation = operation ?? (gemini ? "gemini" : undefined);
    const started = logOperation ? performance.now() : undefined;
    if (gemini && started !== undefined) geminiIngressStarts.set(req, started);
    const decorate = (response: Response) => cors?.decorate(req, response) ?? response;
    const fastDispatch = (response: Promise<Response>) =>
      cors ? response.then(decorate) : response;
    const recordDenial = (response: Response) =>
      decorate(
        logOperation && started !== undefined
          ? recordIngressRejection(
              record,
              logOperation,
              started,
              response,
              getIngressDenial(response),
            )
          : response,
      );
    const peer = typeof env === "string" ? env : (env?.peerAddress ?? env?.getPeerAddress);
    const requestPeer = config.ingressIp && typeof peer === "function" ? peer() : peer;
    if (operation) {
      const prep = ingress.tryPrepareDeferred(req, operation, requestPeer);
      if (prep.kind === "deny") return recordDenial(prep.response);
      if (prep.kind === "allow") {
        return fastDispatch(
          handleInferenceRequest(
            new FastInferenceContext(req),
            proxyDeps,
            operation,
            undefined,
            requestPeer,
            { declaredSize: prep.declaredSize },
            started,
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
              handleInferenceRequest(
                ctx,
                proxyDeps,
                operation,
                undefined,
                requestPeer,
                {
                  preAuth: { snap, key: auth.key, billingAccount: auth.billingAccount },
                  declaredSize: prep.declaredSize,
                  deferredIngress: ingress.activateDeferred(prep.ip),
                },
                started,
              ),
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
              started,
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
      ? denial.then((response) => (response ? recordDenial(response) : dispatch()))
      : denial
        ? recordDenial(denial)
        : dispatch();
  };
}
