import { playgroundProtocolHeaders, preparePlaygroundForwardBody } from "@gateway/ai/playground";
import { playgroundOperations, type PlaygroundOperation } from "@gateway/ai/values";
import {
  GatewayError,
  geminiModelRoutePrefixes,
  publicApiKeyHeaders,
  publicInferencePath,
  publicInferencePaths,
} from "@gateway/contracts";
import type { Hono } from "hono";
import { z } from "zod";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import { parseJsonBody, requireUuid } from "../http.ts";
import { createSessionMiddleware, hashApiKey } from "../security.ts";
import { requireOrgMember } from "./client-orgs.ts";

const ALLOWED_STATIC_PATHS = new Set<string>([
  ...Object.values(publicInferencePaths),
  `${publicInferencePaths.messages}/count_tokens`,
  `${publicInferencePaths.responses}/input_tokens`,
]);

const playgroundProxyBodySchema = z
  .object({
    path: z.string().trim().min(1).max(512).optional(),
    protocol: z.enum(playgroundOperations).optional(),
    model: z.string().trim().min(1).max(150).optional(),
    stream: z.boolean().optional(),
    api_key: z.string().trim().min(1).max(256),
    body: z.record(z.string(), z.unknown()),
  })
  .strict()
  .superRefine((input, ctx) => {
    if (!input.path && (!input.protocol || !input.model)) {
      ctx.addIssue({
        code: "custom",
        path: ["path"],
        message: "Provide either path or both protocol and model",
      });
    }
  });

const FORWARDED_RESPONSE_HEADERS = [
  "x-request-id",
  "x-gateway-routed-model",
  "x-gateway-failover",
  "x-gateway-fallback-reason",
  "x-gateway-cost-decimal",
  "x-gateway-cost-currency",
  "content-disposition",
] as const;

export function isAllowedPlaygroundPath(rawPath: string): boolean {
  if (!rawPath.startsWith("/") || rawPath.startsWith("//") || rawPath.includes("\\")) {
    return false;
  }
  const [pathname] = rawPath.split("?", 1);
  if (!pathname || pathname.includes("..")) return false;
  if (ALLOWED_STATIC_PATHS.has(pathname)) return true;
  return geminiModelRoutePrefixes.some(
    (prefix) => pathname.startsWith(prefix) && pathname.length > prefix.length,
  );
}

function buildTargetRequest(
  gatewayBaseUrl: string,
  input: z.infer<typeof playgroundProxyBodySchema>,
): { readonly url: string; readonly headers: Record<string, string>; readonly body: string } {
  const base = gatewayBaseUrl.replace(/\/+$/, "");
  if (input.protocol && input.model) {
    const protocol: PlaygroundOperation = input.protocol;
    const stream = input.stream ?? input.body.stream === true;
    const targetPath = publicInferencePath(protocol, input.model, stream);
    const payload = preparePlaygroundForwardBody(protocol, input.model, input.body, input.stream);
    return {
      url: `${base}${targetPath}`,
      headers: {
        ...publicApiKeyHeaders(protocol, input.api_key),
        ...playgroundProtocolHeaders(protocol),
        "content-type": "application/json",
      },
      body: JSON.stringify(payload),
    };
  }
  const path = input.path!;
  if (!isAllowedPlaygroundPath(path)) {
    throw new GatewayError(
      400,
      "invalid_playground_path",
      "Path is not an allowed public inference endpoint",
    );
  }
  const isMessages =
    path === publicInferencePaths.messages || path.startsWith(`${publicInferencePaths.messages}/`);
  const isGemini = geminiModelRoutePrefixes.some((prefix) => path.startsWith(prefix));
  const authHeaders: Record<string, string> = isMessages
    ? {
        ...publicApiKeyHeaders("messages", input.api_key),
        ...playgroundProtocolHeaders("messages"),
      }
    : isGemini
      ? publicApiKeyHeaders("gemini", input.api_key)
      : { authorization: `Bearer ${input.api_key}` };
  return {
    url: `${base}${path}`,
    headers: {
      ...authHeaders,
      "content-type": "application/json",
    },
    body: JSON.stringify(input.body),
  };
}

export function registerClientPlaygroundRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  const requireClient = createSessionMiddleware(deps.db, deps.config, "client");

  app.post("/api/v1/orgs/:orgId/playground/proxy", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    await requireOrgMember(deps.db, orgId, auth.user.id);
    const input = await parseJsonBody(c, playgroundProxyBodySchema);

    const keyHash = hashApiKey(input.api_key, deps.config.keyPepper);
    const [keyRow] = await deps.db<{ id: string; enabled: boolean }[]>`
      SELECT id, enabled
      FROM public.api_keys
      WHERE organization_id = ${orgId}::uuid AND key_hash = ${keyHash}
    `;
    if (!keyRow || !keyRow.enabled) {
      throw new GatewayError(
        403,
        "invalid_api_key",
        "API key does not belong to this organization or is disabled",
      );
    }

    const target = buildTargetRequest(deps.config.gatewayBaseUrl, input);
    const fetchFn = deps.playgroundFetch ?? fetch;
    const started = performance.now();
    const upstream = await fetchFn(target.url, {
      method: "POST",
      headers: target.headers,
      body: target.body,
      signal: c.req.raw.signal,
    }).catch((error: unknown) => {
      if (c.req.raw.signal.aborted) {
        throw new GatewayError(499, "client_aborted", "Client disconnected");
      }
      throw new GatewayError(
        502,
        "gateway_unreachable",
        `Failed to reach gateway: ${error instanceof Error ? error.message : String(error)}`,
      );
    });

    const headers = new Headers({
      "content-type": upstream.headers.get("content-type") ?? "application/json",
      "x-playground-latency-ms": String(Math.round(performance.now() - started)),
    });
    for (const name of FORWARDED_RESPONSE_HEADERS) {
      const val = upstream.headers.get(name);
      if (val) headers.set(name, val);
    }
    return new Response(upstream.body, { status: upstream.status, headers });
  });
}
