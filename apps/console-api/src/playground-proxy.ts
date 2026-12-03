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
      const encodedModel = model.split("/").map(encodeURIComponent).join("/");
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
  const payload = target.injectModel ? { ...input.body, model: input.model } : input.body;
  const resp = await fetch(target.url, {
    method: "POST",
    headers: target.headers(input.apiKey),
    body: JSON.stringify(payload),
    signal: input.signal,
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
