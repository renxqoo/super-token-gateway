import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import {
  db,
  makeConfig,
  registerBillingFixture,
  seed,
  waitFor,
} from "./adversarial-billing-fixture.ts";

registerBillingFixture();

test.each(
  (["fixed", "chunked", "wrapped"] as const).flatMap((framing) =>
    (["complete", "timeout", "committed"] as const).map((outcome) => ({ framing, outcome })),
  ),
)(
  "audio shutdown drains or aborts a $framing response ($outcome)",
  async ({ framing, outcome }) => {
    const audio = Uint8Array.of(0x49, 0x44, 0x33, 0, 128, 255);
    const upstreamBody =
      framing === "wrapped"
        ? new TextEncoder().encode(
            JSON.stringify({
              data: { audio: Buffer.from(audio).toString("hex") },
              extra_info: { audio_format: "mp3" },
            }),
          )
        : audio;
    const waitingForTail = Promise.withResolvers<void>();
    const receivedHeaders = Promise.withResolvers<void>();
    const releaseTail = Promise.withResolvers<void>();
    const storedCharge = Promise.withResolvers<void>();
    const releaseAck = Promise.withResolvers<void>();
    let disconnected = false;
    let calls = 0;
    const upstream = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        calls++;
        request.signal.addEventListener(
          "abort",
          () => {
            disconnected = true;
          },
          { once: true },
        );
        let prefix = true;
        const stream = new ReadableStream<Uint8Array>(
          {
            async pull(controller) {
              if (prefix) {
                prefix = false;
                controller.enqueue(upstreamBody.subarray(0, 3));
                return;
              }
              waitingForTail.resolve();
              await releaseTail.promise;
              if (!request.signal.aborted) {
                controller.enqueue(upstreamBody.subarray(3));
                controller.close();
              }
            },
            cancel() {
              disconnected = true;
            },
          },
          { highWaterMark: 0 },
        );
        return new Response(stream, {
          headers: {
            "content-type": framing === "wrapped" ? "application/json" : "audio/mpeg",
            "x-provider-request-id": `audio-${framing}-${outcome}`,
            ...(framing === "fixed" ? { "content-length": String(audio.length) } : {}),
          },
        });
      },
    });
    const runtime = createGatewayRuntime({ config: makeConfig(), db, wasmExecutor: null });
    const remember = runtime.ledger.rememberProviderRequestId.bind(runtime.ledger);
    runtime.ledger.rememberProviderRequestId = async (...args) => {
      const result = await remember(...args);
      setImmediate(receivedHeaders.resolve);
      return result;
    };
    if (outcome === "committed") {
      const commit = runtime.ledger.commitTerminal.bind(runtime.ledger);
      runtime.ledger.commitTerminal = async (input) => {
        const result = await commit(input);
        storedCharge.resolve();
        await releaseAck.promise;
        return result;
      };
    }
    const publicServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request, server) {
        return runtime.fetchPublic(request, {
          getPeerAddress: () => server.requestIP(request)?.address,
        });
      },
    });
    let closing: Promise<void> | undefined;
    try {
      await runtime.start();
      const fixture = await seed(runtime, upstream.url.origin);
      const model = `audio-shutdown-${framing}-${outcome}`;
      await fixture.call("PUT", "/internal/v1/models", { name: model, operations: ["speech"] });
      const price = (side: string, rate: string) =>
        fixture.call("POST", "/internal/v1/prices", {
          side,
          currency: "USD",
          basis: "REQUEST_COMPLETION",
          rates: { requests: { numerator: rate, denominator: "1" } },
          ceilings: { requests: "1" },
        });
      const [customer, supplier] = await Promise.all([
        price("CUSTOMER", "11"),
        price("SUPPLIER", "7"),
      ]);
      await fixture.call("PUT", "/internal/v1/routes", {
        model_name: model,
        channel_id: fixture.channel.id,
        upstream_model: "fixture-audio",
        operation_allowlist: ["speech"],
        billing_price_id: customer.id,
        cost_version_id: supplier.id,
        adapter_overrides: {
          reconciliation_response_id_header: "x-provider-request-id",
          ...(framing === "wrapped" ? { media_dialect: "minimax" } : {}),
        },
      });
      const submit = () =>
        fetch(new URL("/v1/audio/speech", publicServer.url), {
          method: "POST",
          headers: { authorization: `Bearer ${fixture.key}`, "content-type": "application/json" },
          body: JSON.stringify({ model, input: "read this", voice: "alloy" }),
        });
      const pending = submit();
      const phase = await Promise.race([
        waitingForTail.promise.then(() => "upstream"),
        pending.then(() => "response"),
      ]);
      expect(phase).toBe("upstream");
      if (framing !== "fixed") {
        const phase = await Promise.race([
          receivedHeaders.promise.then(() => "headers"),
          pending.then(() => "response"),
        ]);
        expect(phase).toBe("headers");
      }
      if (outcome === "committed") {
        releaseTail.resolve();
        await Promise.race([
          storedCharge.promise,
          pending.then(() => {
            throw new Error("The client response preceded the stored charge");
          }),
        ]);
      }
      closing = runtime.close(outcome === "complete" ? 1000 : outcome === "timeout" ? 100 : 0);
      const rejected = await submit();
      expect(rejected.status).toBe(503);
      expect(await rejected.json()).toMatchObject({ error: { code: "overloaded" } });
      if (outcome === "complete") releaseTail.resolve();
      releaseAck.resolve();
      const response = await pending;
      const requestId = response.headers.get("x-request-id")!;
      expect(requestId).toBeTruthy();
      if (outcome === "complete") {
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toBe("audio/mpeg");
        expect(new Uint8Array(await response.arrayBuffer())).toEqual(audio);
      } else {
        const body = await response.text();
        expect(response.status, body).toBe(503);
        expect(JSON.parse(body)).toMatchObject({ error: { code: "overloaded" } });
        if (outcome === "timeout") await waitFor(async () => disconnected);
      }
      await closing;
      expect(calls).toBe(1);
      expect(runtime.lifecycle.size).toBe(0);
      const billed = await runtime.queries.getRequestBilling(requestId);
      expect(billed).toMatchObject(
        outcome !== "timeout"
          ? { hold: { state: "SETTLED" }, charge: { customerAtoms: "11", supplierCostAtoms: "7" } }
          : { hold: { state: "UNKNOWN" }, charge: null },
      );
    } finally {
      releaseTail.resolve();
      releaseAck.resolve();
      try {
        await (closing ?? runtime.close(0));
      } finally {
        await Promise.all([publicServer.stop(true), upstream.stop(true)]);
      }
    }
  },
);
