import { expect, test } from "bun:test";
import { once } from "node:events";
import { Agent, get, type IncomingMessage } from "node:http";
import {
  registerPublicRequestSocket,
  suspendPublicRequestIdleTimeout,
} from "../public-request-socket.ts";
import { createStreamRelay } from "../inference/attempt/stream-relay.ts";

test("symptom: a completed inference stream leaves its HTTP keep-alive socket open past the idle limit", async () => {
  const idleTimeoutSeconds = 1;
  const listener = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: idleTimeoutSeconds,
    fetch(req, server) {
      registerPublicRequestSocket(req, { server, idleTimeoutSeconds });
      const restoreIdleTimeout = suspendPublicRequestIdleTimeout(req);
      const stream = createStreamRelay(
        async (writer) => {
          await writer.enqueue(new TextEncoder().encode("data: [DONE]\n\n"));
        },
        {
          signal: req.signal,
          cancel() {},
          async fail() {},
          abortedFrame: () => undefined,
          finish: () => restoreIdleTimeout?.(),
        },
      );
      return new Response(stream, { headers: { "content-type": "text/event-stream" } });
    },
  });
  const agent = new Agent({ keepAlive: true });
  try {
    const request = get(listener.url, { agent });
    const [response] = (await once(request, "response")) as [IncomingMessage];
    expect(response.statusCode).toBe(200);
    const socket = response.socket;
    let body = "";
    for await (const chunk of response) body += String(chunk);
    expect(body).toBe("data: [DONE]\n\n");
    expect(socket.destroyed).toBe(false);
    await once(socket, "close", { signal: AbortSignal.timeout(6500) });
    expect(socket.destroyed).toBe(true);
  } finally {
    agent.destroy();
    await listener.stop(true);
  }
}, 8000);
