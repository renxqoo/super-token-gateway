import { ModelError, type Operation } from "@gateway/ai/values";
import { formatProtocolSseError } from "@gateway/ai";
import type { DeadlineScheduler } from "./attempt/host.ts";
import { responseHeaders, type TraceHeaders } from "./attempt/response/http.ts";

const KEEP_ALIVE_FRAME = new TextEncoder().encode(": keep-alive\n\n");

export function withAdaptiveStreamKeepAlive(
  run: () => Promise<Response>,
  options: {
    graceMs: number;
    keepAliveIntervalMs?: number | undefined;
    requestId: string;
    trace: TraceHeaders;
    operation: Operation;
    signal: AbortSignal;
    deadlines: DeadlineScheduler;
    onBridgeStart?: (stop: () => void) => () => void;
    onReaderCancel?: () => void;
    onForward?: (chunk: Uint8Array) => void;
    onBridgeError?: (status: number, code: string, message: string) => void;
  },
): Promise<Response> {
  const {
    graceMs,
    keepAliveIntervalMs = 15_000,
    requestId,
    trace,
    operation,
    signal,
    deadlines,
    onBridgeStart,
    onBridgeError,
  } = options;
  if (!Number.isFinite(graceMs) || graceMs <= 0) {
    return run();
  }

  return new Promise<Response>((resolve, reject) => {
    let settled = false;
    let workPromise: Promise<Response>;

    const cancelGrace = deadlines.schedule(graceMs, () => {
      if (settled || signal.aborted) return;
      settled = true;
      let releaseBridge: (() => void) | undefined;
      let keepAliveTimer: ReturnType<typeof setInterval> | undefined;
      let upstreamReader: ReadableStreamDefaultReader<Uint8Array> | undefined;
      let readerReadyResolve: (() => void) | undefined;
      const readerReady = new Promise<void>((res) => {
        readerReadyResolve = res;
      });
      let streamClosed = false;
      let workSettled = false;
      let released = false;

      const releaseOnce = () => {
        if (released || !streamClosed || !workSettled) return;
        released = true;
        releaseBridge?.();
      };

      const stopKeepAlive = () => {
        if (keepAliveTimer) {
          clearInterval(keepAliveTimer);
          keepAliveTimer = undefined;
        }
      };

      const cancelReader = async () => {
        const reader = upstreamReader;
        if (!reader) return;
        upstreamReader = undefined;
        try {
          await reader.cancel();
        } catch {
          void 0;
        }
        try {
          reader.releaseLock();
        } catch {
          void 0;
        }
      };

      const safeClose = (controller?: ReadableStreamDefaultController<Uint8Array>) => {
        stopKeepAlive();
        signal.removeEventListener("abort", disconnect);
        if (!streamClosed) {
          streamClosed = true;
          try {
            controller?.close();
          } catch {
            void 0;
          }
        }
        releaseOnce();
      };

      let streamController: ReadableStreamDefaultController<Uint8Array> | undefined;
      function disconnect() {
        safeClose(streamController);
        void cancelReader();
      }
      const safeEnqueue = (chunk: Uint8Array): boolean => {
        if (streamClosed || !streamController) return false;
        try {
          streamController.enqueue(chunk);
          return true;
        } catch {
          disconnect();
          return false;
        }
      };

      const finishError = (status: number, code: string, message: string) => {
        workSettled = true;
        if (
          !signal.aborted &&
          safeEnqueue(formatProtocolSseError(operation, status, code, message, requestId))
        ) {
          onBridgeError?.(status, code, message);
        } else {
          onBridgeError?.(499, "client_aborted", "Client disconnected");
        }
        readerReadyResolve?.();
        safeClose(streamController);
      };

      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          streamController = controller;
          signal.addEventListener("abort", disconnect, { once: true });
          safeEnqueue(KEEP_ALIVE_FRAME);
          keepAliveTimer = setInterval(() => {
            if (streamClosed || signal.aborted) {
              stopKeepAlive();
              return;
            }
            if ((controller.desiredSize ?? 0) > 0) safeEnqueue(KEEP_ALIVE_FRAME);
          }, keepAliveIntervalMs);
          keepAliveTimer.unref();

          void workPromise
            .then(async (resp) => {
              stopKeepAlive();
              if (streamClosed || signal.aborted) {
                onBridgeError?.(499, "client_aborted", "Client disconnected");
                void resp.body?.cancel().catch(() => undefined);
                workSettled = true;
                readerReadyResolve?.();
                safeClose(controller);
                return;
              }
              if (resp.status >= 200 && resp.status < 300 && resp.body) {
                upstreamReader = resp.body.getReader();
                workSettled = true;
                readerReadyResolve?.();
                return;
              }
              let code = "upstream_failed";
              let message = `Upstream returned HTTP ${resp.status}`;
              try {
                const payload = (await resp.json()) as {
                  error?: { code?: unknown; gateway_code?: unknown; message?: unknown };
                };
                const errorCode =
                  operation === "gemini" ? payload?.error?.gateway_code : payload?.error?.code;
                if (typeof errorCode === "string") code = errorCode;
                if (typeof payload?.error?.message === "string") message = payload.error.message;
              } catch {
                void 0;
              }
              finishError(resp.status, code, message);
            })
            .catch((err: unknown) => {
              stopKeepAlive();
              const status = err instanceof ModelError ? err.status : 502;
              const code = err instanceof ModelError ? err.code : "upstream_failed";
              const message = err instanceof Error ? err.message : "All upstream channels failed";
              finishError(status, code, message);
            });
        },
        async pull(controller) {
          await readerReady;
          if (streamClosed || signal.aborted) {
            await cancelReader();
            workSettled = true;
            safeClose(controller);
            return;
          }
          const reader = upstreamReader;
          if (!reader) {
            workSettled = true;
            safeClose(controller);
            return;
          }
          try {
            while (true) {
              const { value, done } = await reader.read();
              if (done) {
                upstreamReader = undefined;
                try {
                  reader.releaseLock();
                } catch {
                  void 0;
                }
                safeClose(controller);
                return;
              }
              if (value && value.byteLength > 0) {
                if (safeEnqueue(value)) options.onForward?.(value);
                return;
              }
            }
          } catch {
            await cancelReader();
            safeClose(controller);
          }
        },
        async cancel() {
          if (!streamClosed) options.onReaderCancel?.();
          safeClose();
          await cancelReader();
        },
      });

      releaseBridge = onBridgeStart?.(disconnect);
      resolve(
        new Response(stream, {
          status: 200,
          headers: responseHeaders(requestId, trace, {
            "content-type": "text/event-stream; charset=utf-8",
            "cache-control": "no-cache",
          }),
        }),
      );
    });

    workPromise = run();
    workPromise.then(
      (resp) => {
        cancelGrace();
        if (!settled) {
          settled = true;
          resolve(resp);
        }
      },
      (err) => {
        cancelGrace();
        if (!settled) {
          settled = true;
          reject(err);
        }
      },
    );
  });
}
