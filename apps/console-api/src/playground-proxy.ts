import {
  ADMIN_PLAYGROUND_SCOPE,
  GatewayError,
  PLAYGROUND_PROXY_HEADER,
  publicApiKeyHeaders,
  publicInferencePath,
} from "@gateway/contracts";
import { playgroundProtocolHeaders, preparePlaygroundForwardBody } from "@gateway/ai/playground";
import { playgroundOperations, type PlaygroundOperation } from "@gateway/ai/values";
import { z } from "zod";

export const playgroundKeySchema = z.string().trim().min(1).max(256);

export const playgroundInputSchema = z.strictObject({
  protocol: z.enum(playgroundOperations).default("chat"),
  model: z.string().trim().min(1).max(150),
  stream: z.boolean().optional(),
  body: z.record(z.string(), z.unknown()),
});

const PLAYGROUND_GATEWAY_HEADERS = [
  "x-request-id",
  "x-gateway-routed-model",
  "x-gateway-failover",
  "x-gateway-fallback-reason",
  "x-gateway-cost-decimal",
  "x-gateway-cost-currency",
  "content-disposition",
] as const;

export const PLAYGROUND_RESPONSE_HEADERS = [
  "x-playground-latency-ms",
  ...PLAYGROUND_GATEWAY_HEADERS,
];

export function resolvePlaygroundTarget(
  gatewayBaseUrl: string,
  protocol: PlaygroundOperation,
  model: string,
  stream: boolean,
): { url: string; headers: (apiKey: string) => Record<string, string> } {
  return {
    url: gatewayBaseUrl.replace(/\/+$/, "") + publicInferencePath(protocol, model, stream),
    headers: (apiKey) => ({
      ...publicApiKeyHeaders(protocol, apiKey),
      ...playgroundProtocolHeaders(protocol),
      "content-type": "application/json",
    }),
  };
}

export async function forwardPlaygroundRequest(input: {
  gatewayPublicUrl: string;
  protocol: PlaygroundOperation;
  model: string;
  apiKey: string;
  billingAccount?: { id: string; revision: number };
  body: Record<string, unknown>;
  stream?: boolean | undefined;
  signal: AbortSignal;
}): Promise<Response> {
  const stream = input.stream ?? input.body.stream === true;
  const target = resolvePlaygroundTarget(
    input.gatewayPublicUrl,
    input.protocol,
    input.model,
    stream,
  );
  const started = performance.now();
  const payload = preparePlaygroundForwardBody(
    input.protocol,
    input.model,
    input.body,
    input.stream,
  );
  const resp = await fetch(target.url, {
    method: "POST",
    headers: {
      ...target.headers(input.apiKey),
      [PLAYGROUND_PROXY_HEADER]: input.billingAccount
        ? `${input.billingAccount.id}/${input.billingAccount.revision}`
        : ADMIN_PLAYGROUND_SCOPE,
    },
    body: JSON.stringify(payload),
    signal: input.signal,
  }).catch((error: unknown) => {
    if (input.signal.aborted) {
      throw new GatewayError(499, "client_aborted", "Client disconnected");
    }
    throw error;
  });
  const contentType = resp.headers.get("content-type") ?? "application/json";
  const headers = new Headers({
    "content-type": contentType,
    "x-playground-latency-ms": String(Math.round(performance.now() - started)),
  });
  for (const name of PLAYGROUND_GATEWAY_HEADERS) {
    const val = resp.headers.get(name);
    if (val) headers.set(name, val);
  }
  return new Response(resp.body, { status: resp.status, headers });
}

export async function forwardPlaygroundMultipart(input: {
  gatewayPublicUrl: string;
  protocol: PlaygroundOperation;
  model: string;
  apiKey: string;
  billingAccount?: { id: string; revision: number };
  formData: FormData;
  signal: AbortSignal;
}): Promise<Response> {
  const target = resolvePlaygroundTarget(
    input.gatewayPublicUrl,
    input.protocol,
    input.model,
    false,
  );
  const started = performance.now();
  const baseHeaders = { ...target.headers(input.apiKey) };
  delete baseHeaders["content-type"];
  const resp = await fetch(target.url, {
    method: "POST",
    headers: {
      ...baseHeaders,
      [PLAYGROUND_PROXY_HEADER]: input.billingAccount
        ? `${input.billingAccount.id}/${input.billingAccount.revision}`
        : ADMIN_PLAYGROUND_SCOPE,
    },
    body: input.formData,
    signal: input.signal,
  }).catch((error: unknown) => {
    if (input.signal.aborted) {
      throw new GatewayError(499, "client_aborted", "Client disconnected");
    }
    throw error;
  });
  const contentType = resp.headers.get("content-type") ?? "application/json";
  const headers = new Headers({
    "content-type": contentType,
    "x-playground-latency-ms": String(Math.round(performance.now() - started)),
  });
  for (const name of PLAYGROUND_GATEWAY_HEADERS) {
    const val = resp.headers.get(name);
    if (val) headers.set(name, val);
  }
  return new Response(resp.body, { status: resp.status, headers });
}
