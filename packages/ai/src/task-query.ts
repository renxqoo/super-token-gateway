import { ModelError } from "./values/errors.ts";
import type { AsyncTaskProviderConfig } from "./provider/config.ts";
import { canRenderProviderTaskId } from "./provider/async-tasks.ts";
import { sanitizeProviderHeaders } from "./provider/guards.ts";

export type TaskQueryRequest = { method: "GET"; url: URL; headers: Headers };

export function planTaskQuery(options: {
  baseUrl: string;
  query: AsyncTaskProviderConfig;
  providerHeaders: Record<string, string> | undefined;
  channelHeaders: Record<string, string> | undefined;
  upstreamTaskId: string;
}): TaskQueryRequest {
  const { baseUrl, query, upstreamTaskId } = options;
  if (!canRenderProviderTaskId(upstreamTaskId, query.query_path)) {
    throw new ModelError(502, "invalid_upstream_task", "Provider task ID cannot be used in query");
  }
  const base = new URL(baseUrl);
  const normalizedBase = baseUrl.endsWith("/") ? baseUrl.slice(0, -1) : baseUrl;
  const interpolated = query.query_path.replaceAll(
    "${task_id}",
    encodeURIComponent(upstreamTaskId),
  );
  const suffix = interpolated.startsWith("/") ? interpolated : `/${interpolated}`;
  const url = new URL(`${normalizedBase}${suffix}`);
  if (url.origin !== base.origin) {
    throw new ModelError(502, "invalid_provider_config", "Async query URL escaped base origin");
  }
  if (query.query_param) {
    url.searchParams.set(query.query_param, upstreamTaskId);
  }
  const headers = new Headers({ accept: "application/json" });
  const extraHeaders = sanitizeProviderHeaders({
    ...options.providerHeaders,
    ...options.channelHeaders,
  });
  for (const [name, value] of Object.entries(extraHeaders)) {
    headers.set(name, value);
  }
  return { method: "GET", url, headers };
}
