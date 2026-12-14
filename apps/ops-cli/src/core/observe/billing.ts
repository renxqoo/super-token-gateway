import type { StgConfig } from "../config/schema.ts";
import type { StgSecrets } from "../config/secrets.ts";
import { apiError } from "../errors.ts";
import type { HostExecutor } from "../host/executor.ts";

export type BillingClient = {
  checkConservation(): Promise<Record<string, unknown>>;
  listHolds(
    limit?: number,
    state?: "HELD" | "SETTLED" | "RELEASED" | "UNKNOWN" | "CONFLICT",
  ): Promise<Record<string, unknown>>;
  listReconciliationCases(limit?: number): Promise<Record<string, unknown>>;
  financeSummary(): Promise<Record<string, unknown>>;
};

export function createBillingClient(
  host: HostExecutor,
  config: StgConfig,
  secrets: StgSecrets,
): BillingClient {
  const baseUrl =
    config.console.gateway_internal_url ?? `http://127.0.0.1:${config.gateway.internal_port}`;
  const headers = {
    authorization: `Bearer ${secrets.gateway_cli_token}`,
    accept: "application/json",
  };

  async function getJson(
    path: string,
    options?: { acceptConservation500?: boolean },
  ): Promise<Record<string, unknown>> {
    const res = await host.probeHttp(`${baseUrl}${path}`, { headers, timeoutMs: 8_000 });
    if (!res.ok) {
      if (options?.acceptConservation500 && res.status === 500 && res.body.trim().startsWith("{")) {
        try {
          const parsed: unknown = JSON.parse(res.body);
          if (parsed && typeof parsed === "object" && "ok" in parsed) {
            return parsed as Record<string, unknown>;
          }
        } catch {
          void 0;
        }
      }
      throw apiError(
        "gateway_billing_query_failed",
        `Gateway internal API ${path} returned HTTP ${res.status}${res.error ? ` (${res.error})` : ""}`,
        res.status || 503,
        "Verify Gateway internal listener is running and stg-cli-observer credential is synced",
      );
    }
    const parsed: unknown = JSON.parse(res.body);
    return parsed && typeof parsed === "object"
      ? (parsed as Record<string, unknown>)
      : { raw: parsed };
  }

  return {
    checkConservation: () =>
      getJson("/internal/v1/audit/conservation", { acceptConservation500: true }),
    listHolds: (limit = 50, state = "HELD") =>
      getJson(`/internal/v1/holds?state=${encodeURIComponent(state)}&limit=${limit}`),
    listReconciliationCases: (limit = 50) =>
      getJson(`/internal/v1/reconciliation/cases?limit=${limit}`),
    financeSummary: () => getJson("/internal/v1/finance/summary"),
  };
}
