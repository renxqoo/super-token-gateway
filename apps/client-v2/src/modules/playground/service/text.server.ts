import 'server-only';
import { createOpenAI } from '@ai-sdk/openai';
import {
  APICallError,
  createUIMessageStreamResponse,
  experimental_streamTextLowMemory,
  StreamProviderError,
  toUIMessageStream,
} from 'ai';
import { generationTimeoutMs } from '../../../lib/generation-deadlines';
import { isRecord } from '../../../lib/validation';
import { coreChatStreamError } from '../contract';
import { errorCode, errorStatus } from './errors.server';
import { nativeRequest } from '../native-request';
import type { Core } from './core.server';
import type { PlaygroundInput } from './input.server';
import { readChatStream } from './chat-upstream.server';

export async function streamChat(
  input: Extract<PlaygroundInput, { kind: 'text' }>,
  core: Core,
  {
    headers,
    observer,
    upstream,
  }: { headers: Headers; observer: AbortSignal; upstream: AbortController },
) {
  const native = nativeRequest(input);
  const timeout = setTimeout(
    () => upstream.abort(new DOMException('Core chat response timed out', 'TimeoutError')),
    generationTimeoutMs,
  );
  try {
    const startedAt = performance.now();
    const response = await core.request(native.path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: native.body,
    });
    return observeChat(
      chatResponse(response, input.model, { headers, signal: core.signal, upstream, startedAt }),
      observer,
    );
  } catch (error) {
    const code = errorCode(error);
    if (code) headers.set('X-OneAster-Playground-Error', code);
    return Response.json({ ok: false }, { status: errorStatus(error), headers });
  } finally {
    clearTimeout(timeout);
  }
}

export function replayChat(
  response: Response,
  model: string,
  options: { headers: Headers; signal?: AbortSignal },
) {
  return chatResponse(response, model, options);
}

function streamProvider(stream: Response) {
  return createOpenAI({
    apiKey: 'playground-stream',
    baseURL: 'http://localhost',
    fetch: () => Promise.resolve(stream),
  });
}

function chatResponse(
  response: Response,
  model: string,
  {
    headers,
    signal,
    upstream,
    startedAt,
  }: { headers: Headers; signal?: AbortSignal; upstream?: AbortController; startedAt?: number },
) {
  const stream = readChatStream(response, { signal, upstream });
  function cancelUnreadStream() {
    if (!stream.body?.locked) void stream.body?.cancel().catch(() => {});
  }
  const provider = streamProvider(stream);
  let ttftMs: number | undefined;
  const result = experimental_streamTextLowMemory({
    model: provider.chat(model),
    prompt: 'Read the existing Playground response',
    maxRetries: 0,
    abortSignal: signal,
    onError: cancelUnreadStream,
  });
  return createUIMessageStreamResponse({
    headers,
    ...(upstream && { keepAliveMs: 15_000 }),
    stream: toUIMessageStream({
      stream: result.stream,
      sendReasoning: false,
      messageMetadata: ({ part }) => {
        if (
          startedAt !== undefined &&
          part.type === 'text-delta' &&
          part.text &&
          ttftMs === undefined
        )
          ttftMs = Math.max(0, Math.round(performance.now() - startedAt));
        return startedAt !== undefined && part.type === 'finish' && part.finishReason !== 'error'
          ? {
              status: response.status,
              ttftMs,
              inputTokens: part.totalUsage.inputTokens,
              outputTokens: part.totalUsage.outputTokens,
            }
          : undefined;
      },
      onError: chatStreamError,
    }),
  });
}

function observeChat(response: Response, observer: AbortSignal) {
  const { body } = response;
  if (!body) return response;
  const reader = body.getReader();
  let detached = false;
  let onDisconnect: () => void;
  function detach() {
    if (detached) return;
    detached = true;
    observer.removeEventListener('abort', onDisconnect);
    void drainChat(reader).catch(() => {});
  }
  function release() {
    observer.removeEventListener('abort', onDisconnect);
    reader.releaseLock();
  }
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      onDisconnect = () => {
        detach();
        controller.close();
      };
      if (observer.aborted) onDisconnect();
      else observer.addEventListener('abort', onDisconnect, { once: true });
    },
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (detached) return;
        if (done) {
          release();
          controller.close();
        } else controller.enqueue(value);
      } catch (error) {
        if (detached) return;
        release();
        controller.error(error);
      }
    },
    cancel: detach,
  });
  return new Response(stream, response);
}

async function drainChat(reader: ReadableStreamDefaultReader<Uint8Array>) {
  try {
    for (;;) {
      if ((await reader.read()).done) return;
    }
  } finally {
    reader.releaseLock();
  }
}

function chatStreamError(error: unknown) {
  const isUpstream =
    StreamProviderError.isInstance(error) ||
    (APICallError.isInstance(error) &&
      isRecord(error.data) &&
      typeof error.data.message === 'string');
  return isUpstream ? coreChatStreamError : 'playground_stream_interrupted';
}
