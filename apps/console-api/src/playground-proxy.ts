import { ADMIN_PLAYGROUND_SCOPE, GatewayError, PLAYGROUND_PROXY_HEADER } from "@gateway/contracts";
import { z } from "zod";

export const PLAYGROUND_PROTOCOLS = [
  "chat",
  "responses",
  "messages",
  "gemini",
  "images",
  "videos",
  "speech",
  "music",
  "embeddings",
  "rerank",
] as const;

export const playgroundKeySchema = z.string().trim().min(1).max(256);

export const playgroundInputSchema = z.strictObject({
  protocol: z.enum(PLAYGROUND_PROTOCOLS).default("chat"),
  model: z.string().trim().min(1).max(150),
  stream: z.boolean().optional(),
  body: z.record(z.string(), z.unknown()),
});

export type PlaygroundProtocol = (typeof PLAYGROUND_PROTOCOLS)[number];

const PLAYGROUND_GATEWAY_HEADERS = [
  "x-request-id",
  "x-gateway-routed-model",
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
  protocol: PlaygroundProtocol,
  model: string,
  stream: boolean,
): { url: string; headers: (apiKey: string) => Record<string, string>; injectModel: boolean } {
  const base = gatewayBaseUrl.replace(/\/+$/, "");
  const bearerHeaders = (apiKey: string) => ({
    authorization: `Bearer ${apiKey}`,
    "content-type": "application/json",
  });
  switch (protocol) {
    case "responses":
      return { url: `${base}/v1/responses`, headers: bearerHeaders, injectModel: true };
    case "messages":
      return {
        url: `${base}/v1/messages`,
        headers: (apiKey) => ({
          "x-api-key": apiKey,
          "anthropic-version": "2023-06-01",
          "content-type": "application/json",
        }),
        injectModel: true,
      };
    case "gemini": {
      const action = stream ? "streamGenerateContent" : "generateContent";
      const qs = stream ? "?alt=sse" : "";
      const encodedModel = encodeURIComponent(model);
      return {
        url: `${base}/v1beta/models/${encodedModel}:${action}${qs}`,
        headers: (apiKey) => ({
          "x-goog-api-key": apiKey,
          "content-type": "application/json",
        }),
        injectModel: false,
      };
    }
    case "images":
      return { url: `${base}/v1/images/generations`, headers: bearerHeaders, injectModel: true };
    case "videos":
      return { url: `${base}/v1/videos`, headers: bearerHeaders, injectModel: true };
    case "speech":
      return { url: `${base}/v1/audio/speech`, headers: bearerHeaders, injectModel: true };
    case "music":
      return { url: `${base}/v1/music/generations`, headers: bearerHeaders, injectModel: true };
    case "embeddings":
      return { url: `${base}/v1/embeddings`, headers: bearerHeaders, injectModel: true };
    case "rerank":
      return { url: `${base}/v1/rerank`, headers: bearerHeaders, injectModel: true };
    default:
      return { url: `${base}/v1/chat/completions`, headers: bearerHeaders, injectModel: true };
  }
}

export async function forwardPlaygroundRequest(input: {
  gatewayPublicUrl: string;
  protocol: PlaygroundProtocol;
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
  const { stream: _, ...geminiBody } = input.body;
  const payload = target.injectModel
    ? {
        ...input.body,
        ...((input.protocol === "chat" ||
          input.protocol === "responses" ||
          input.protocol === "messages") &&
        input.stream !== undefined
          ? { stream }
          : {}),
        model: input.model,
      }
    : geminiBody;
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
