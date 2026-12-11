import { expect, test } from "bun:test";
import { once } from "node:events";
import { createServer } from "node:http";
import { createGatewayRuntime } from "@gateway/gateway";
import {
  chatRequest,
  db,
  makeConfig,
  registerBillingFixture,
  seed,
  waitFor,
} from "./adversarial-billing-fixture.ts";

registerBillingFixture();

test.each(["content-length", "chunked"] as const)(
  "property: a %s speech transfer must be complete before a request-based charge",
  async (framing) => {
    const audio = Uint8Array.from([0x49, 0x44, 0x33, 0x00, 0xff, 0x80, 0x01, 0x7f]);
    let delivered = audio.length;
    const prefixSent = Promise.withResolvers<void>();
    const releaseTail = Promise.withResolvers<void>();
    const received: string[] = [];
    const upstream = createServer(async (request) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      const { input } = JSON.parse(Buffer.concat(chunks).toString());
      received.push(input);
      const head = "HTTP/1.1 200 OK\r\nContent-Type: audio/mpeg\r\nConnection: close\r\n";
      const partial = audio.subarray(0, delivered);
      const chunksOnWire =
        delivered > 0
          ? [Buffer.from(`${delivered.toString(16)}\r\n`), partial, Buffer.from("\r\n")]
          : [];
      if (delivered === audio.length) chunksOnWire.push(Buffer.from("0\r\n\r\n"));
      const wire = Buffer.concat(
        framing === "content-length"
          ? [Buffer.from(`${head}Content-Length: ${audio.length}\r\n\r\n`), partial]
          : [Buffer.from(`${head}Transfer-Encoding: chunked\r\n\r\n`), ...chunksOnWire],
      );
      if (delivered === audio.length) {
        request.socket.write(wire.subarray(0, wire.length - 6), () => prefixSent.resolve());
        await releaseTail.promise;
        request.socket.end(wire.subarray(wire.length - 6));
      } else request.socket.end(wire);
    });
    upstream.listen(0, "127.0.0.1");
    const runtime = createGatewayRuntime({ config: makeConfig(), db, wasmExecutor: null });
    try {
      await once(upstream, "listening");
      const address = upstream.address();
      if (!address || typeof address === "string")
        throw new Error("Expected TCP upstream listener");
      await runtime.start();
      const fixture = await seed(runtime, `http://127.0.0.1:${address.port}`);
      const model = `speech-wire-${crypto.randomUUID().slice(0, 8)}`;
      await fixture.call("PUT", "/internal/v1/models", {
        name: model,
        operations: ["speech"],
        max_output_tokens: 50,
      });
      const price = (side: string, atoms: string) =>
        fixture.call("POST", "/internal/v1/prices", {
          side,
          currency: "USD",
          basis: "REQUEST_COMPLETION",
          rates: { requests: { numerator: atoms, denominator: "1" } },
          ceilings: { requests: "1" },
        });
      const [customer, supplier] = await Promise.all([
        price("CUSTOMER", "11"),
        price("SUPPLIER", "7"),
      ]);
      await fixture.call("PUT", "/internal/v1/routes", {
        model_name: model,
        channel_id: fixture.channel.id,
        upstream_model: "voice-fixture",
        operation_allowlist: ["speech"],
        billing_price_id: customer.id,
        cost_version_id: supplier.id,
      });
      const inputs: string[] = [];
      for (const size of [audio.length, 0, 3, audio.length - 1]) {
        delivered = size;
        const input = `Sentence for transfer length ${size}`;
        inputs.push(input);
        const pending = runtime.fetchPublic(
          new Request("http://gateway.local/v1/audio/speech", {
            method: "POST",
            headers: { authorization: `Bearer ${fixture.key}`, "content-type": "application/json" },
            body: JSON.stringify({ model, input, voice: "alloy" }),
          }),
        );
        if (size === audio.length) {
          try {
            const first = await Promise.race([
              prefixSent.promise.then(() => "prefix"),
              Promise.resolve(pending).then(() => "response"),
            ]);
            expect(first).toBe("prefix");
            const holds = await db<{ state: string }[]>`
              SELECT state FROM public.billing_holds WHERE billing_account_id = ${fixture.billingAccountId}::uuid
            `;
            expect(holds.map((hold) => hold.state)).toEqual(["HELD"]);
          } finally {
            releaseTail.resolve();
            await pending;
          }
        }
        const response = await pending;
        const billing = await fixture.call(
          "GET",
          `/internal/v1/requests/${response.headers.get("x-request-id")}`,
        );
        if (size === audio.length) {
          expect(response.status).toBe(200);
          expect(response.headers.get("content-type")).toBe("audio/mpeg");
          expect(new Uint8Array(await response.arrayBuffer())).toEqual(audio);
          expect(billing).toMatchObject({
            hold: { state: "SETTLED" },
            charge: { customerAtoms: "11" },
          });
        } else {
          expect(response.status, `delivered ${size} of ${audio.length}`).toBe(502);
          expect(response.headers.get("content-type")).toStartWith("application/json");
          await response.text();
          expect(billing).toMatchObject({ hold: { state: "UNKNOWN" }, charge: null });
        }
      }
      expect(received).toEqual(inputs);
    } finally {
      releaseTail.resolve();
      await runtime.close();
      upstream.closeAllConnections();
      await new Promise<void>((resolve) => upstream.close(() => resolve()));
    }
  },
);

const sse =
  [
    'data: {"id":"format","model":"m","choices":[{"index":0,"delta":{"content":"completed output"},"finish_reason":null}]}',
    'data: {"id":"format","model":"m","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15}}',
    "data: [DONE]",
  ].join("\n\n") + "\n\n";

async function chatWithUpstream(
  reply: () => Response,
  stream = false,
  inspectResponse?: (response: Response) => Promise<void>,
  gatewayIdleTimeout = 10,
) {
  const requestedModes: boolean[] = [];
  const upstream = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const payload = (await request.json()) as { stream?: boolean };
      requestedModes.push(payload.stream === true);
      return reply();
    },
  });
  const runtime = createGatewayRuntime({
    config: makeConfig({ streamIdleTimeoutMs: 8000 }),
    db,
    wasmExecutor: null,
  });
  let gateway: ReturnType<typeof Bun.serve> | undefined;
  try {
    await runtime.start();
    const fixture = await seed(runtime, upstream.url.origin);
    const model = `format-${crypto.randomUUID().slice(0, 8)}`;
    await fixture.call("PUT", "/internal/v1/models", {
      name: model,
      operations: ["chat"],
      max_output_tokens: 50,
    });
    await fixture.call("PUT", "/internal/v1/routes", {
      model_name: model,
      channel_id: fixture.channel.id,
      upstream_model: "m",
      operation_allowlist: ["chat"],
      billing_price_id: fixture.customer.id,
      cost_version_id: fixture.supplier.id,
    });
    gateway = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      idleTimeout: gatewayIdleTimeout,
      fetch(req, server) {
        return runtime.fetchPublic(
          req,
          { getPeerAddress: () => server.requestIP(req)?.address },
          { server, idleTimeoutSeconds: gatewayIdleTimeout },
        );
      },
    });
    const path = new URL("/v1/chat/completions", gateway.url);
    const response = await fetch(new Request(path, chatRequest(fixture.key, model, { stream })));
    await inspectResponse?.(response);
    const contentType = response.headers.get("content-type");
    const requestId = response.headers.get("x-request-id");
    const wire = await response.text();
    expect(requestedModes).toEqual([stream]);
    const billing = await fixture.call("GET", `/internal/v1/requests/${requestId}`);
    return { status: response.status, contentType, wire, billing };
  } finally {
    await gateway?.stop(true);
    upstream.stop(true);
    await runtime.close();
  }
}

test.each([
  ["forbidden lead byte", [0xff]],
  ["unexpected continuation", [0x80]],
  ["overlong sequence", [0xc0, 0xaf]],
  ["encoded UTF-16 surrogate", [0xed, 0xa0, 0x80]],
  ["above U+10FFFF", [0xf4, 0x90, 0x80, 0x80]],
] as const)(
  "symptom: upstream JSON with %s is accepted or reported as an internal error",
  async (_name, invalid) => {
    const bytes = Buffer.concat([
      Buffer.from('{"choices":[{"message":{"content":"'),
      Uint8Array.from(invalid),
      Buffer.from('"}}]}'),
    ]);
    for (const chunked of [false, true]) {
      const result = await chatWithUpstream(() => {
        const body = chunked
          ? new ReadableStream<Uint8Array>({
              start(controller) {
                for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
                controller.close();
              },
            })
          : bytes;
        return new Response(body, { headers: { "content-type": "application/json" } });
      });
      expect(result.status).toBe(502);
      expect(JSON.parse(result.wire)).toMatchObject({ error: { code: "invalid_upstream_json" } });
      expect(result.billing).toMatchObject({ hold: { state: "UNKNOWN" }, charge: null });
    }
  },
);

test.each(["¢", "界", "😀"])(
  "symptom: truncated UTF-8 in an upstream JSON string returns internal_error (%s)",
  async (value) => {
    const bytes = new TextEncoder().encode(value);
    const prefix = Buffer.from('{"choices":[{"message":{"content":"');
    const suffix = Buffer.from('"}}]}');
    for (let kept = 1; kept < bytes.length; kept++) {
      const result = await chatWithUpstream(
        () =>
          new Response(Buffer.concat([prefix, bytes.subarray(0, kept), suffix]), {
            headers: { "content-type": "application/json" },
          }),
      );
      expect(result.status).toBe(502);
      expect(JSON.parse(result.wire)).toMatchObject({ error: { code: "invalid_upstream_json" } });
      expect(result.billing).toMatchObject({ hold: { state: "UNKNOWN" }, charge: null });
    }
  },
);

test.each(["text/event-stream", "text/event-stream; charset=UTF-8", "Text/Event-Stream"])(
  "symptom: non-streaming chat returns SSE and settles when upstream ignores the stream flag (%s)",
  async (contentType) => {
    const result = await chatWithUpstream(
      () => new Response(sse, { headers: { "content-type": contentType } }),
    );
    expect(result.status).toBe(502);
    expect(result.contentType).toStartWith("application/json");
    expect(JSON.parse(result.wire)).toMatchObject({ error: { code: "invalid_upstream" } });
    expect(result.billing).toMatchObject({ hold: { state: "UNKNOWN" }, charge: null });
  },
);

test("chat closes an unexpected upstream SSE body before it ends", async () => {
  let upstreamCancelled = false;
  await chatWithUpstream(
    () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(sse.slice(0, sse.indexOf("\n\n") + 2)));
          },
          cancel() {
            upstreamCancelled = true;
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      ),
    false,
    async (response) => {
      expect(response.status).toBe(502);
      await waitFor(async () => upstreamCancelled);
    },
  );
});

test("chat with stream enabled delivers the same SSE and settles the reported usage", async () => {
  const result = await chatWithUpstream(
    () => new Response(sse, { headers: { "content-type": "text/event-stream" } }),
    true,
  );
  expect(result.status).toBe(200);
  expect(result.contentType).toStartWith("text/event-stream");
  expect(result.wire).toContain("completed output");
  expect(result.wire.trimEnd()).toEndWith("data: [DONE]");
  expect(result.billing).toMatchObject({
    hold: { state: "SETTLED" },
    charge: { customerAtoms: "10" },
  });
});

test("symptom: an SSE pause below the inference deadline must survive the public socket idle timeout", async () => {
  const result = await chatWithUpstream(
    () => {
      const firstFrameEnd = sse.indexOf("\n\n") + 2;
      const bytes = new TextEncoder();
      let cancelled = false;
      return new Response(
        new ReadableStream<Uint8Array>({
          async start(controller) {
            controller.enqueue(bytes.encode(sse.slice(0, firstFrameEnd)));
            await Bun.sleep(5200);
            if (cancelled) return;
            controller.enqueue(bytes.encode(sse.slice(firstFrameEnd)));
            controller.close();
          },
          cancel() {
            cancelled = true;
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
    },
    true,
    undefined,
    1,
  );
  expect(result.status).toBe(200);
  expect(result.wire).toContain("completed output");
  expect(result.wire.trimEnd()).toEndWith("data: [DONE]");
  expect(result.billing).toMatchObject({ hold: { state: "SETTLED" } });
}, 12000);
