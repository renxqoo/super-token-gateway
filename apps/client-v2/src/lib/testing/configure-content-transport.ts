import { beforeEach, afterEach, vi } from 'vitest';
import { TransformStream, WritableStream } from 'node:stream/web';

export function configureContentTransport() {
  beforeEach(() => {
    vi.stubGlobal('AbortController', nativeAbortController);
    vi.stubGlobal('AbortSignal', nativeAbortController().signal.constructor);
    vi.stubGlobal('TransformStream', TransformStream);
  });
  afterEach(() => vi.unstubAllGlobals());
}

function nativeAbortController() {
  let signal: AbortSignal | undefined;
  const writer = new WritableStream({
    start({ signal: active }) {
      signal = active;
    },
  }).getWriter();
  if (!signal) throw new Error('Missing native server stream signal');
  return {
    signal,
    abort(reason?: unknown) {
      void writer.abort(reason).catch(() => {});
    },
  };
}
