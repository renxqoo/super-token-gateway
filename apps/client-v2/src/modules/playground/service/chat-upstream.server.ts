import 'server-only';
import { generationTimeoutMs } from '../../../lib/generation-deadlines';
import { rejectRequest } from './errors.server';

const maxChatEventBytes = 8 * 1024 * 1024;
const dataField = [100, 97, 116, 97, 58];

export function readChatStream(
  response: Response,
  { signal, upstream }: { signal?: AbortSignal; upstream?: AbortController },
) {
  const { body, headers } = response;
  if (!body || !/^text\/event-stream(?:\s*;|$)/i.test(headers.get('content-type') ?? '')) {
    void body?.cancel().catch(() => {});
    rejectRequest(502);
  }

  return new Response(guardChatBody(body, signal, upstream), { headers });
}

function guardChatBody(
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
  upstream?: AbortController,
) {
  const source = chatReader(body, signal);
  const checkFrames = chatFrames();
  let remaining = generationTimeoutMs;

  function abortStalledChat() {
    upstream?.abort(new DOMException('Core chat stream stalled', 'TimeoutError'));
  }

  return new ReadableStream<Uint8Array>(
    {
      start: source.observeAbort,
      async pull(controller) {
        const started = performance.now();
        const timeout = upstream ? setTimeout(abortStalledChat, remaining) : undefined;
        try {
          const { done, value } = await source.read();
          if (source.released) return;
          upstream?.signal.throwIfAborted();
          if (done) {
            source.release();
            controller.close();
            return;
          }
          if (checkFrames(value)) remaining = generationTimeoutMs;
          else remaining = Math.max(0, remaining - (performance.now() - started));
          if (upstream && remaining === 0) abortStalledChat();
          if (!source.released) controller.enqueue(value);
        } catch (error) {
          if (source.released) return;
          void source.cancel(error).catch(() => {});
          controller.error(error);
        } finally {
          clearTimeout(timeout);
        }
      },
      cancel: source.cancel,
    },
    { highWaterMark: 0 },
  );
}

function chatReader(body: ReadableStream<Uint8Array>, signal?: AbortSignal) {
  const reader = body.getReader();
  let released = false;
  let onAbort: () => void;

  function release() {
    signal?.removeEventListener('abort', onAbort);
    reader.releaseLock();
    released = true;
  }

  async function cancel(reason: unknown) {
    if (released) return;
    const cancellation = reader.cancel(reason);
    release();
    await cancellation;
  }

  function observeAbort(controller: ReadableStreamDefaultController<Uint8Array>) {
    if (!signal) return;
    onAbort = () => {
      controller.error(signal.reason);
      void cancel(signal.reason).catch(() => {});
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }

  return {
    get released() {
      return released;
    },
    read: () => reader.read(),
    release,
    cancel,
    observeAbort,
  };
}

function chatFrames() {
  let eventBytes = 0;
  let lineBytes = 0;
  let matchedDataBytes = 0;
  let carriageReturn = false;
  return (chunk: Uint8Array) => {
    let progress = false;
    for (let index = 0; index < chunk.length; index += 1) {
      const byte = chunk[index];
      if (byte === 10 && carriageReturn) {
        carriageReturn = false;
        continue;
      }
      carriageReturn = byte === 13;
      eventBytes += 1;
      if (eventBytes > maxChatEventBytes) rejectRequest(502);
      if (carriageReturn || byte === 10) {
        if (lineBytes === 0) eventBytes = 0;
        progress ||= matchedDataBytes === dataField.length;
        lineBytes = 0;
        matchedDataBytes = 0;
        continue;
      }
      if (lineBytes < dataField.length && byte === dataField[lineBytes]) matchedDataBytes += 1;
      lineBytes += 1;
    }
    return progress;
  };
}
