const exposed =
  "x-request-id, x-trace-id, traceparent, x-gateway-channel, x-gateway-routed-model, x-gateway-failover, x-gateway-fallback-reason, x-gateway-dropped-fields, x-gateway-clamped-max-tokens, x-gateway-cost-decimal, x-gateway-cost-currency, x-gateway-token-count-source, x-should-retry, x-gateway-billing-status, retry-after";

export function createPublicCors(origins: readonly string[] | undefined) {
  if (!origins?.length) return;
  const allowed = new Set(origins);
  const wildcard = allowed.has("*");
  function allowedOrigin(req: Request) {
    const origin = req.headers.get("origin");
    if (origin && (wildcard || allowed.has(origin))) return wildcard ? "*" : origin;
  }

  return {
    preflight(req: Request) {
      const origin = allowedOrigin(req);
      const vary = wildcard ? {} : { vary: "Origin" };
      if (!origin) return new Response(null, { status: 403, headers: vary });
      return new Response(null, {
        status: 204,
        headers: {
          ...vary,
          "access-control-allow-origin": origin,
          "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
          "access-control-allow-headers":
            "authorization, content-type, x-api-key, x-goog-api-key, anthropic-version, anthropic-beta, idempotency-key, x-session-id, x-affinity-key, x-prompt-cache-key, x-tags, x-litellm-tags, x-gateway-model, http-referer, x-title, traceparent",
          "access-control-expose-headers": exposed,
          "access-control-max-age": "600",
        },
      });
    },
    decorate(req: Request, response: Response) {
      const origin = allowedOrigin(req);
      if (!origin && wildcard) return response;
      const headers = new Headers(response.headers);
      if (origin) {
        headers.set("access-control-allow-origin", origin);
        headers.set("access-control-expose-headers", exposed);
      }
      if (
        !wildcard &&
        !headers
          .get("vary")
          ?.split(",")
          .some((entry) => {
            const name = entry.trim().toLowerCase();
            return name === "origin" || name === "*";
          })
      ) {
        headers.append("vary", "Origin");
      }
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    },
  };
}

export type PublicCors = ReturnType<typeof createPublicCors>;
