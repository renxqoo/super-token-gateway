import { fetchContentResponse, isContentMediaType } from '../../lib/content/server';
import { createDeadline, runAbortable } from '../../lib/async';
import 'server-only';
import { readContentOrigin } from '../../lib/content/server';
import { isContentId } from '../../lib/content/content-id';
import { contentBudgets } from '../../lib/content/content-policy';
import { MODEL_PREVIEW_HEADERS, validPreviewGrant } from './preview-contract';

interface MediaLifetime {
  signal: AbortSignal;
  response?: Response;
  reader?: ReadableStreamDefaultReader<Uint8Array>;
  cleanup: () => void;
}
export async function readPreviewMedia(request: Request, bindingId: string, grant: string) {
  const origin = readContentOrigin();
  if (!origin || !isContentId(bindingId) || !validPreviewGrant(grant)) return failure(401);
  const lifetime = mediaLifetime(request);
  try {
    const response = await runAbortable(lifetime.signal, () =>
      fetchContentResponse(
        new URL(`/v1/preview/media/${bindingId}`, origin),
        {
          method: request.method === 'HEAD' ? 'HEAD' : 'GET',
          headers: mediaRequestHeaders(request, grant),
          cache: 'no-store',
          credentials: 'omit',
          redirect: 'manual',
          referrerPolicy: 'no-referrer',
          signal: lifetime.signal,
        },
        lifetime.signal,
      ),
    );
    lifetime.response = response;
    return previewMediaResponse(request, response, lifetime);
  } catch {
    lifetime.cleanup();
    return failure(503);
  }
}
function mediaLifetime(request: Request): MediaLifetime {
  const deadline = createDeadline(contentBudgets.exportTimeoutMilliseconds, {
    signal: request.signal,
  });
  let closed = false;
  const lifetime: MediaLifetime = {
    signal: deadline.signal,
    cleanup() {
      if (closed) return;
      closed = true;
      deadline.signal.removeEventListener('abort', lifetime.cleanup);
      deadline.cancel();
      if (lifetime.reader) cancelReader(lifetime.reader);
      else if (lifetime.response?.body && !lifetime.response.body.locked)
        void lifetime.response.body.cancel().catch(() => {});
    },
  };
  deadline.signal.addEventListener('abort', lifetime.cleanup, { once: true });
  if (deadline.signal.aborted) lifetime.cleanup();
  return lifetime;
}
function cancelReader(reader: ReadableStreamDefaultReader<Uint8Array>) {
  void reader
    .cancel()
    .catch(() => {})
    .finally(() => {
      try {
        reader.releaseLock();
      } catch {}
    });
}
function previewMediaResponse(request: Request, response: Response, lifetime: MediaLifetime) {
  const status = upstreamFailure(response.status);
  if (status !== null) {
    lifetime.cleanup();
    return failure(status);
  }
  const headers = mediaResponseHeaders(response);
  if (request.method === 'HEAD' || response.status === 304 || response.status === 416) {
    lifetime.cleanup();
    return new Response(null, { status: response.status, headers });
  }
  if (
    !isContentMediaType(response.headers.get('content-type')?.split(';')[0]?.trim()) ||
    !response.body
  ) {
    lifetime.cleanup();
    return failure(503);
  }
  const reader = response.body
    .pipeThrough(new TransformStream(), { signal: lifetime.signal })
    .getReader();
  lifetime.reader = reader;
  return new Response(mediaStream(reader, lifetime), { status: response.status, headers });
}
function mediaStream(reader: ReadableStreamDefaultReader<Uint8Array>, lifetime: MediaLifetime) {
  return new ReadableStream<Uint8Array>({
    async pull(output) {
      try {
        const next = await runAbortable(lifetime.signal, () => reader.read());
        if (next.done) {
          lifetime.cleanup();
          output.close();
        } else output.enqueue(next.value);
      } catch {
        lifetime.cleanup();
        output.error(new Error('Preview media unavailable'));
      }
    },
    cancel() {
      lifetime.cleanup();
    },
  });
}

function failure(status: number) {
  return Response.json(
    { error: 'preview_media_unavailable' },
    { status, headers: MODEL_PREVIEW_HEADERS },
  );
}

function mediaRequestHeaders(request: Request, grant: string) {
  const headers = new Headers({ Authorization: `Bearer ${grant}` });
  for (const name of ['range', 'if-range', 'if-none-match', 'if-modified-since']) {
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  return headers;
}
function mediaResponseHeaders(response: Response) {
  const headers = new Headers(MODEL_PREVIEW_HEADERS);
  for (const name of [
    'content-type',
    'content-length',
    'content-range',
    'accept-ranges',
    'etag',
    'last-modified',
  ]) {
    const value = response.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  if (headers.get('content-type')?.split(';')[0]?.trim() === 'application/pdf')
    headers.set('content-disposition', 'attachment');
  return headers;
}

function upstreamFailure(status: number) {
  if ([200, 206, 304, 416].includes(status)) return null;
  return [401, 403, 404].includes(status) ? status : 503;
}
