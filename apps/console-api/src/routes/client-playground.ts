import { playgroundProtocolHeaders, preparePlaygroundForwardBody } from "@gateway/ai/playground";
import { playgroundOperations, type PlaygroundOperation } from "@gateway/ai/values";
import {
  GatewayError,
  geminiModelRoutePrefixes,
  hasControlChar,
  publicApiKeyHeaders,
  publicInferencePath,
  publicInferencePaths,
} from "@gateway/contracts";
import { inCidrs } from "@gateway/runtime";
import type { Context, Hono } from "hono";
import { z } from "zod";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import { DetailedGatewayError, getClientIp, parseJsonBody, requireUuid } from "../http.ts";
import { createSessionMiddleware, hashApiKey } from "../security.ts";
import { requireOrgMember } from "./client-orgs.ts";

const ALLOWED_STATIC_PATHS = new Set<string>([
  ...Object.values(publicInferencePaths),
  `${publicInferencePaths.messages}/count_tokens`,
  `${publicInferencePaths.responses}/input_tokens`,
]);

const PLAYGROUND_FORBIDDEN_RE = /%2e|%5c/i;
const GEMINI_ACTION_PATH_RE =
  /^\/v1(?:beta)?\/models\/((?:[A-Za-z0-9._:@-]|%3[Aa]|%40|%2[Ff])+):(?:generateContent|streamGenerateContent)$/;
const SAFE_MODEL_SEGMENT_RE = /^[A-Za-z0-9._:@-]+(?:\/[A-Za-z0-9._:@-]+)*$/;

function isSafeModelSegment(segment: string): boolean {
  if (!SAFE_MODEL_SEGMENT_RE.test(segment) || segment.includes("..")) return false;
  return segment.split("/").every((part) => part.length > 0 && part !== "." && part !== "..");
}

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

export function normalizeAllowedPlaygroundPath(rawPath: string): string | null {
  if (
    !rawPath.startsWith("/") ||
    rawPath.startsWith("//") ||
    rawPath.includes("\\") ||
    rawPath.includes("#") ||
    hasControlChar(rawPath) ||
    PLAYGROUND_FORBIDDEN_RE.test(rawPath)
  ) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(rawPath, "http://gateway.local");
  } catch {
    return null;
  }
  if (
    parsed.origin !== "http://gateway.local" ||
    parsed.pathname.startsWith("//") ||
    parsed.pathname.includes("..") ||
    parsed.hash.length > 0
  ) {
    return null;
  }
  const isStatic = ALLOWED_STATIC_PATHS.has(parsed.pathname);
  const geminiMatch = GEMINI_ACTION_PATH_RE.exec(parsed.pathname);
  let isGemini = false;
  if (geminiMatch) {
    let decodedModel: string;
    try {
      decodedModel = decodeURIComponent(geminiMatch[1]!);
    } catch {
      return null;
    }
    if (
      decodedModel.includes("\\") ||
      hasControlChar(decodedModel) ||
      !isSafeModelSegment(decodedModel)
    ) {
      return null;
    }
    isGemini = true;
  }
  if (!isStatic && !isGemini) return null;
  const entries = [...parsed.searchParams.entries()];
  if (entries.length === 0) {
    return parsed.search.length > 0 ? null : parsed.pathname;
  }
  if (!isGemini || entries.length !== 1) return null;
  const [key, val] = entries[0]!;
  if (key !== "alt" || val !== "sse") return null;
  return `${parsed.pathname}?alt=sse`;
}

export function isAllowedPlaygroundPath(rawPath: string): boolean {
  return normalizeAllowedPlaygroundPath(rawPath) !== null;
}

function buildTargetRequest(
  gatewayBaseUrl: string,
  input: z.infer<typeof playgroundProxyBodySchema>,
): { readonly url: string; readonly headers: Record<string, string>; readonly body: string } {
  const base = gatewayBaseUrl.replace(/\/+$/, "");
  if (input.protocol && input.model) {
    const protocol: PlaygroundOperation = input.protocol;
    if (protocol === "gemini" && !isSafeModelSegment(input.model)) {
      throw new GatewayError(
        400,
        "invalid_playground_path",
        "Model identifier contains disallowed characters",
      );
    }
    const stream = input.stream ?? input.body.stream === true;
    const rawTargetPath = publicInferencePath(protocol, input.model, stream);
    const normalizedPath = normalizeAllowedPlaygroundPath(rawTargetPath);
    if (!normalizedPath) {
      throw new GatewayError(
        400,
        "invalid_playground_path",
        "Path is not an allowed public inference endpoint",
      );
    }
    const payload = preparePlaygroundForwardBody(protocol, input.model, input.body, input.stream);
    return {
      url: `${base}${normalizedPath}`,
      headers: {
        ...publicApiKeyHeaders(protocol, input.api_key),
        ...playgroundProtocolHeaders(protocol),
        "content-type": "application/json",
      },
      body: JSON.stringify(payload),
    };
  }
  const normalizedPath = normalizeAllowedPlaygroundPath(input.path!);
  if (!normalizedPath) {
    throw new GatewayError(
      400,
      "invalid_playground_path",
      "Path is not an allowed public inference endpoint",
    );
  }
  const isMessages =
    normalizedPath === publicInferencePaths.messages ||
    normalizedPath.startsWith(`${publicInferencePaths.messages}/`);
  const isGemini = geminiModelRoutePrefixes.some((prefix) => normalizedPath.startsWith(prefix));
  const authHeaders: Record<string, string> = isMessages
    ? {
        ...publicApiKeyHeaders("messages", input.api_key),
        ...playgroundProtocolHeaders("messages"),
      }
    : isGemini
      ? publicApiKeyHeaders("gemini", input.api_key)
      : { authorization: `Bearer ${input.api_key}` };
  return {
    url: `${base}${normalizedPath}`,
    headers: {
      ...authHeaders,
      "content-type": "application/json",
    },
    body: JSON.stringify(input.body),
  };
}

async function forwardPlaygroundToGateway(
  c: Context<ConsoleEnv>,
  deps: ConsoleDeps,
  input: z.infer<typeof playgroundProxyBodySchema>,
): Promise<Response> {
  const target = buildTargetRequest(deps.config.gatewayBaseUrl, input);
  const clientIp = getClientIp(c);
  const requestHeaders = clientIp
    ? { ...target.headers, "x-forwarded-for": clientIp }
    : target.headers;
  const fetchFn = deps.playgroundFetch ?? fetch;
  const started = performance.now();
  const upstream = await fetchFn(target.url, {
    method: "POST",
    headers: requestHeaders,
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
}

export function registerClientPlaygroundRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  const requireClient = createSessionMiddleware(deps.db, deps.config, "client");

  app.post("/api/v1/orgs/:orgId/playground/proxy", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    await requireOrgMember(deps.db, orgId, auth.user.id);
    const input = await parseJsonBody(c, playgroundProxyBodySchema);

    const keyHash = hashApiKey(input.api_key, deps.config.keyPepper);
    const [keyRow] = await deps.db<
      {
        id: string;
        enabled: boolean;
        allowed_ip_cidrs: string[] | null;
        org_allowed_ip_cidrs: string[] | null;
      }[]
    >`
      SELECT
        k.id,
        k.enabled,
        k.allowed_ip_cidrs,
        o.allowed_ip_cidrs AS org_allowed_ip_cidrs
      FROM public.api_keys k
      JOIN public.organizations o ON o.id = k.organization_id
      WHERE k.organization_id = ${orgId}::uuid AND k.key_hash = ${keyHash}
    `;
    if (!keyRow || !keyRow.enabled) {
      throw new GatewayError(
        403,
        "invalid_api_key",
        "API key does not belong to this organization or is disabled",
      );
    }

    const clientIp = getClientIp(c);
    const orgCidrs = Array.isArray(keyRow.org_allowed_ip_cidrs) ? keyRow.org_allowed_ip_cidrs : [];
    if (orgCidrs.length > 0 && (!clientIp || !inCidrs(clientIp, orgCidrs))) {
      throw new DetailedGatewayError(
        403,
        "ip_not_allowed",
        "Client IP is not permitted by organization allowed_ip_cidrs",
        { client_ip: clientIp, organization_id: orgId },
      );
    }
    const keyCidrs = Array.isArray(keyRow.allowed_ip_cidrs) ? keyRow.allowed_ip_cidrs : [];
    if (keyCidrs.length > 0 && (!clientIp || !inCidrs(clientIp, keyCidrs))) {
      throw new DetailedGatewayError(
        403,
        "ip_not_allowed",
        "Client IP is not permitted by API key allowed_ip_cidrs",
        { client_ip: clientIp, api_key_id: keyRow.id },
      );
    }

    return forwardPlaygroundToGateway(c, deps, input);
  });
}

export function registerAdminPlaygroundRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  const requireAdmin = createSessionMiddleware(deps.db, deps.config, "admin");

  app.post("/admin/v1/playground/completions", requireAdmin, async (c) => {
    const input = await parseJsonBody(c, playgroundProxyBodySchema);
    return forwardPlaygroundToGateway(c, deps, input);
  });
}
