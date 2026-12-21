const portArg = process.argv.find((a) => a.startsWith("--port="));
const delayArg = process.argv.find((a) => a.startsWith("--delay-ms="));
const port = portArg ? Number(portArg.slice("--port=".length)) : 19090;
const delayMs = delayArg ? Number(delayArg.slice("--delay-ms=".length)) : 0;

if (!Number.isInteger(port) || port <= 0 || port > 65535) {
  throw new RangeError(`Invalid --port: ${portArg}`);
}
if (!Number.isFinite(delayMs) || delayMs < 0) {
  throw new RangeError(`Invalid --delay-ms: ${delayArg}`);
}

const CHAT_RESPONSE_BYTES = new TextEncoder().encode(
  JSON.stringify({
    id: "chatcmpl-bench",
    object: "chat.completion",
    created: 1735689600,
    model: "gpt-4o",
    choices: [
      {
        index: 0,
        message: { role: "assistant", content: "ok" },
        finish_reason: "stop",
      },
    ],
    usage: {
      prompt_tokens: 12,
      completion_tokens: 8,
      total_tokens: 20,
    },
  }),
);

const MODELS_RESPONSE_BYTES = new TextEncoder().encode(
  JSON.stringify({ object: "list", data: [{ id: "gpt-4o" }] }),
);

const HEALTH_RESPONSE_BYTES = new TextEncoder().encode(
  JSON.stringify({ status: "ready", delay_ms: delayMs }),
);

const JSON_HEADERS = {
  "content-type": "application/json",
  connection: "keep-alive",
} as const;

const server = Bun.serve({
  hostname: "127.0.0.1",
  port,
  idleTimeout: 120,
  async fetch(req: Request): Promise<Response> {
    const url = req.url;
    if (req.method === "POST" && url.includes("/chat/completions")) {
      if (req.body) await req.bytes();
      if (delayMs > 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, delayMs));
      }
      return new Response(CHAT_RESPONSE_BYTES, { status: 200, headers: JSON_HEADERS });
    }
    if (req.method === "GET" && url.endsWith("/healthz")) {
      return new Response(HEALTH_RESPONSE_BYTES, { status: 200, headers: JSON_HEADERS });
    }
    if (req.method === "GET" && url.includes("/models")) {
      return new Response(MODELS_RESPONSE_BYTES, { status: 200, headers: JSON_HEADERS });
    }
    return new Response("Not Found", { status: 404 });
  },
});

const shutdown = async () => {
  await server.stop(true);
  process.exit(0);
};
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());
