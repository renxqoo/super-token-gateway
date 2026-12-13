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

test("adaptive stream bridge reports a cancelled request when work rejects after the client disconnects", async () => {
  const { scheduler, flush } = manualScheduler();
  const deferred = Promise.withResolvers<Response>();
  const finished = Promise.withResolvers<void>();
  const controller = new AbortController();
  const terminal: [number, string][] = [];
  const response = withAdaptiveStreamKeepAlive(() => deferred.promise, {
    graceMs: 100,
    requestId: "req-cancel-before-upstream-headers",
    trace,
    operation: "chat",
    signal: controller.signal,
    deadlines: scheduler,
    onBridgeStart: () => finished.resolve,
    onBridgeError: (status, code) => terminal.push([status, code]),
  });

  flush();
  const body = (await response).body!;
  controller.abort();
  await body.cancel();
  deferred.reject(new GatewayError(504, "upstream_timeout", "Upstream timed out"));
  await finished.promise;
  expect(terminal).toEqual([[499, "client_aborted"]]);
});

test.each([false, true])(
  "request abort strands the bridge owner under backpressure after business frame=%s",
  async (readContent) => {
    const { scheduler, flush } = manualScheduler();
    const deferred = Promise.withResolvers<Response>();
    const ac = new AbortController();
    let releases = 0;
    let cancellations = 0;
    const response = withAdaptiveStreamKeepAlive(() => deferred.promise, {
      graceMs: 100,
      requestId: "req-backpressure",
      trace,
      operation: "chat",
      signal: ac.signal,
      deadlines: scheduler,
      onBridgeStart: () => () => {
        releases++;
      },
    });
    flush();
    const reader = (await response).body!.getReader();
    const source = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new TextEncoder().encode("data: hello\n\n"));
      },
      cancel() {
        cancellations++;
      },
    });
    try {
      deferred.resolve(new Response(source));
      await deferred.promise;
      if (readContent) {
        expect(new TextDecoder().decode((await reader.read()).value)).toContain("keep-alive");
        expect(new TextDecoder().decode((await reader.read()).value)).toContain("hello");
      }
      expect(source.locked).toBe(true);
      expect(releases).toBe(0);
      ac.abort();
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect({ releases, cancellations, locked: source.locked }).toEqual({
        releases: 1,
        cancellations: 1,
        locked: false,
      });
    } finally {
      await reader.cancel();
    }
    expect(releases).toBe(1);
  },
);

test.each(["drain", "reader"] as const)(
  "bridge %s fails to interrupt pending work while the body is backpressured",
  async (reason) => {
    const { scheduler, flush } = manualScheduler();
    const deferred = Promise.withResolvers<Response>();
    let stop: (() => void) | undefined;
    let released = 0;
    let cancelled = 0;
    const response = withAdaptiveStreamKeepAlive(() => deferred.promise, {
      graceMs: 100,
      requestId: "abort-bridge",
      trace,
      operation: "chat",
      signal: new AbortController().signal,
      deadlines: scheduler,
      onBridgeStart: (interrupt) => {
        stop = interrupt;
        return () => {
          released++;
        };
      },
      onReaderCancel: () => {
        cancelled++;
      },
    });
    flush();
    const body = (await response).body!;
    try {
      if (reason === "reader") await body.cancel();
      else stop?.();
      deferred.resolve(new Response("late"));
      await deferred.promise;
      await Promise.resolve();
      expect([cancelled, released]).toEqual([reason === "reader" ? 1 : 0, 1]);
    } finally {
      await body.cancel();
    }
  },
);
