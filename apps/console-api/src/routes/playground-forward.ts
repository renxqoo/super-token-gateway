import { z } from "zod";
import { GatewayError } from "@gateway/contracts";
import { protocols, type Protocol } from "@gateway/kernel";

export const playgroundKeySchema = z.string().trim().min(1).max(256);

export const playgroundInputSchema = z.strictObject({
  protocol: z.enum(protocols).default("chat"),
  model: z.string().trim().min(1).max(150),
  body: z.record(z.string(), z.unknown()),
});

function playgroundEndpoint(protocol: Protocol, model: string, stream: boolean) {
  switch (protocol) {
    case "chat":
      return "/v1/chat/completions";
    case "responses":
      return "/v1/responses";
    case "messages":
      return "/v1/messages";
    case "gemini":
      return `/v1beta/models/${encodeURIComponent(model)}:${stream ? "streamGenerateContent?alt=sse" : "generateContent"}`;
  }
}

function playgroundHeaders(protocol: Protocol, apiKey: string): Record<string, string> {
  const contentType = { "content-type": "application/json" };
  switch (protocol) {
    case "messages":
      return { ...contentType, "x-api-key": apiKey, "anthropic-version": "2023-06-01" };
    case "gemini":
      return { ...contentType, "x-goog-api-key": apiKey };
    default:
      return { ...contentType, authorization: `Bearer ${apiKey}` };
  }
}

export async function forwardPlayground(
  gatewayBaseUrl: string,
  input: z.output<typeof playgroundInputSchema>,
  apiKey: string,
  signal: AbortSignal,
): Promise<Response> {
  const { protocol, model, body } = input;
  const { stream, ...geminiBody } = body;
  const url =
    gatewayBaseUrl.replace(/\/+$/, "") + playgroundEndpoint(protocol, model, stream === true);
  const started = performance.now();
  const payload = protocol === "gemini" ? geminiBody : { ...body, model };
  const response = await fetch(url, {
    method: "POST",
    headers: playgroundHeaders(protocol, apiKey),
    body: JSON.stringify(payload),
    signal,
  }).catch((error: unknown) => {
    if (signal.aborted) {
      throw new GatewayError(499, "client_aborted", "Client disconnected");
    }
    throw error;
  });
  const headers = new Headers({
    "content-type": response.headers.get("content-type") ?? "application/json",
    "x-playground-latency-ms": String(Math.round(performance.now() - started)),
  });
  for (const name of ["x-request-id", "x-gateway-routed-model"]) {
    const value = response.headers.get(name);
    if (value) headers.set(name, value);
  }
  return new Response(response.body, { status: response.status, headers });
}
