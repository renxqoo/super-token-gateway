import { GatewayError, readBounded } from "@gateway/contracts";
import type { createTransport } from "./network.ts";

export async function fetchSupplierAccountingBody(
  transport: Pick<ReturnType<typeof createTransport>, "fetch">,
  url: URL,
  token: string,
  timeoutMs: number,
  stop: AbortSignal,
  mode: "receipt" | "page" = "receipt",
): Promise<string> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = AbortSignal.any([stop, timeout]);
  try {
    const response = await transport.fetch(
      url,
      {
        method: "GET",
        headers: { authorization: "Bearer " + token, accept: "application/json" },
        signal,
        dispatchDeadline: performance.now() + timeoutMs,
        redirect: "manual",
      },
      false,
    );
    if (!response.ok) {
      await response.body?.cancel();
      throw new GatewayError(
        502,
        `poll_http_${response.status}`,
        "Upstream receipt query was rejected",
      );
    }
    return new TextDecoder("utf-8", { fatal: true }).decode(
      await readBounded(response.body, mode === "page" ? 1024 * 1024 : 64 * 1024, signal),
    );
  } catch (error) {
    if (error instanceof GatewayError) throw error;
    throw new GatewayError(
      timeout.aborted ? 504 : 502,
      timeout.aborted ? "poll_timeout" : "poll_request_failed",
      "Upstream receipt query did not complete",
    );
  }
}
