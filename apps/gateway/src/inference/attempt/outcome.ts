import { ProviderCapacityError, ProviderPluginFaultError } from "@gateway/ai";
import { GatewayError } from "@gateway/contracts";
import type { AttemptTelemetry } from "./host.ts";

export function localFaultError(err: unknown): GatewayError | undefined {
  if (err instanceof ProviderCapacityError)
    return new GatewayError(503, "provider_capacity_unavailable", err.message);
  if (err instanceof ProviderPluginFaultError)
    return new GatewayError(502, "provider_plugin_fault", err.message);
  return undefined;
}

export function respondClientAborted(telemetry: Pick<AttemptTelemetry, "emitAccessLog">): Response {
  telemetry.emitAccessLog(499, "client_aborted");
  return new Response(null, { status: 499 });
}
