import { expect, test } from "bun:test";
import { GatewayError } from "@gateway/contracts";
import { withAdaptiveStreamKeepAlive } from "../inference/adaptive-stream-bridge.ts";
import type { DeadlineScheduler } from "../inference/attempt/host.ts";

function manualScheduler(): { scheduler: DeadlineScheduler; flush: () => void } {
  const callbacks: (() => void)[] = [];
  const register = (_ms: number, fn: () => void) => {
    callbacks.push(fn);
    return () => {
      const idx = callbacks.indexOf(fn);
      if (idx >= 0) callbacks.splice(idx, 1);
    };
  };
  return {
    scheduler: {
      schedule: register,
      scheduleCoarse: register,
    },
    flush() {
      for (const fn of callbacks.splice(0)) fn();
    },
  };
}

const trace = {
  traceId: "0123456789abcdef0123456789abcdef",
  traceparent: "00-0123456789abcdef0123456789abcdef-0123456789abcdef-01",
};

test("adaptive stream bridge emits SSE error frame and releases bridge owner when work rejects after grace", async () => {
  const { scheduler, flush } = manualScheduler();
  const deferred = Promise.withResolvers<Response>();
  let releasedCount = 0;
  let bridgeErrorCode = "";
  const ac = new AbortController();

  const responsePromise = withAdaptiveStreamKeepAlive(() => deferred.promise, {
    graceMs: 100,
    keepAliveIntervalMs: 60_000,
    requestId: "req-err",
    trace,
    operation: "chat",
    signal: ac.signal,
    deadlines: scheduler,
    onBridgeStart: () => () => {
      releasedCount++;
    },
    onBridgeError: (_status, code) => {
      bridgeErrorCode = code;
    },
  });

  flush();
  const res = await responsePromise;
  expect(res.status).toBe(200);
  expect(releasedCount).toBe(0);

  deferred.reject(new GatewayError(503, "margin_guard_blocked", "blocked"));
  const body = await res.text();
  expect(body).toContain(": keep-alive");
  expect(body).toContain("margin_guard_blocked");
  expect(bridgeErrorCode).toBe("margin_guard_blocked");
  expect(releasedCount).toBe(1);
});

test("adaptive stream bridge cancels upstream reader and releases owner exactly once on client cancel", async () => {
  const { scheduler, flush } = manualScheduler();
  const deferred = Promise.withResolvers<Response>();
  let releasedCount = 0;
  let upstreamCancelled = false;
  const ac = new AbortController();

  const responsePromise = withAdaptiveStreamKeepAlive(() => deferred.promise, {
    graceMs: 100,
    keepAliveIntervalMs: 60_000,
    requestId: "req-cancel",
    trace,
    operation: "chat",
    signal: ac.signal,
    deadlines: scheduler,
    onBridgeStart: () => () => {
      releasedCount++;
    },
  });

  flush();
  const res = await responsePromise;
  const encoder = new TextEncoder();
  const upstreamStream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode('data: {"chunk":1}\n\n'));
    },
    cancel() {
      upstreamCancelled = true;
    },
  });
  deferred.resolve(
    new Response(upstreamStream, {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    }),
  );

  const reader = res.body!.getReader();
  const first = await reader.read();
  expect(new TextDecoder().decode(first.value)).toContain(": keep-alive");
  const second = await reader.read();
  expect(new TextDecoder().decode(second.value)).toContain('{"chunk":1}');
  expect(releasedCount).toBe(0);

  await reader.cancel();
  expect(upstreamCancelled).toBe(true);
  expect(releasedCount).toBe(1);
});

test("adaptive stream bridge waits for in-flight work settlement before releasing when client cancels early", async () => {
  const { scheduler, flush } = manualScheduler();
  const deferred = Promise.withResolvers<Response>();
  let releasedCount = 0;
  let lateStreamCancelled = false;
  const ac = new AbortController();

  const responsePromise = withAdaptiveStreamKeepAlive(() => deferred.promise, {
    graceMs: 100,
    keepAliveIntervalMs: 60_000,
    requestId: "req-early-cancel",
    trace,
    operation: "chat",
    signal: ac.signal,
    deadlines: scheduler,
    onBridgeStart: () => () => {
      releasedCount++;
    },
  });

  flush();
  const res = await responsePromise;
  await res.body!.cancel();
  expect(releasedCount).toBe(0);

  deferred.resolve(
    new Response(
      new ReadableStream<Uint8Array>({
        cancel() {
          lateStreamCancelled = true;
        },
      }),
      { status: 200 },
    ),
  );
  await Bun.sleep(10);
  expect(lateStreamCancelled).toBe(true);
  expect(releasedCount).toBe(1);
});
