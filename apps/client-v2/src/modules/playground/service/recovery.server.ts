import 'server-only';
import { generationTimeoutMs } from '../../../lib/generation-deadlines';
import { isRecord } from '../../../lib/validation';
import type { AuthenticatedAccess } from '../../auth/server';
import {
  acceptsMedia,
  chatPath,
  coreErrorSourceHeader,
  recoveryStatusHeader,
  videoTaskId,
} from '../contract';
import { createCore, type Core } from './core.server';
import { rejectRequest } from './errors.server';
import { classifyUpstreamFailure } from './upstream-error.server';
import {
  imageItems,
  mediaItemsResponse,
  decodeBase64,
  binaryMediaResponse,
} from './media-result.server';
import { audioTextResponse } from './audio.server';
import { replayChat } from './text.server';
import { recoveryMetadata } from './recovery-metadata.server';
import { videoReceiptSigner } from './video-receipt.server';

const nativeResultLimit = 4 * 1024 * 1024;
const snapshotEnvelopeLimit = 6 * nativeResultLimit + 64 * 1024;

interface SavedResponse {
  body: string;
  content_type: string;
  complete: boolean;
  status: number;
  encoding?: 'base64';
}

export async function recoverPlayground(
  request: Request,
  access: AuthenticatedAccess,
  headers: Headers,
) {
  const query = new URL(request.url).searchParams;
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(generationTimeoutMs)]);
  const core = createCore(access, signal);
  const snapshot = await readSnapshot(query, core);
  headers.set('X-OneAster-Request-ID', String(snapshot.request_id));
  const intent = query.get('intent');
  if (intent) headers.set('X-OneAster-Intent-ID', intent);
  if (query.get('result') !== '1') return Response.json(recoveryMetadata(snapshot), { headers });
  if (snapshot.request_path === chatPath)
    headers.set(recoveryStatusHeader, String(snapshot.status));
  const model = query.get('model');
  if (!model || model.length > 255) rejectRequest();
  if (
    snapshot.task_status_url &&
    !['/pg/images/generations', '/pg/images/edits'].includes(String(snapshot.request_path))
  )
    return recoverVideo(snapshot.task_status_url, { access, model, headers });
  return recoverOutput(snapshot, { model, headers, signal });
}

async function readSnapshot(query: URLSearchParams, core: Core) {
  const intent = query.get('intent');
  const requestId = query.get('request');
  const id = intent ?? requestId;
  if ((intent && requestId) || !id || !/^[A-Za-z0-9_-]{1,100}$/.test(id)) rejectRequest();
  const path = requestId
    ? `/pg/requests/${encodeURIComponent(id)}`
    : `/pg/requests/by-intent?intent_id=${encodeURIComponent(id)}`;
  const snapshot = await core.json(path, { maximum: snapshotEnvelopeLimit });
  if (
    typeof snapshot.request_id !== 'string' ||
    typeof snapshot.request_path !== 'string' ||
    typeof snapshot.status !== 'string'
  )
    rejectRequest(502);
  recoveryMetadata(snapshot);
  if (isRecord(snapshot.response) && typeof snapshot.response.body === 'string') {
    const limit =
      snapshot.response.encoding === 'base64'
        ? Math.ceil(nativeResultLimit / 3) * 4
        : nativeResultLimit;
    if (Buffer.byteLength(snapshot.response.body) > limit) rejectRequest(502);
  }
  return snapshot;
}

function recoverVideo(
  url: unknown,
  { access, model, headers }: { access: AuthenticatedAccess; model: string; headers: Headers },
) {
  const match =
    typeof url === 'string' && /^\/pg\/(videos|tasks)\/([A-Za-z0-9_-]{1,256})$/.exec(url);
  if (!match || !videoTaskId.test(match[2])) rejectRequest(502);
  return Response.json(
    {
      taskId: match[2],
      proof: videoReceiptSigner(access, model, match[1] === 'tasks' ? 'audio' : 'video')(match[2]),
      ...(match[1] === 'tasks' ? { kind: 'audio' } : {}),
    },
    { headers, status: 202 },
  );
}

function readSavedResponse(value: unknown): SavedResponse {
  if (
    !isRecord(value) ||
    typeof value.body !== 'string' ||
    typeof value.content_type !== 'string' ||
    typeof value.complete !== 'boolean' ||
    typeof value.status !== 'number' ||
    !Number.isInteger(value.status) ||
    value.status < 200 ||
    value.status > 599
  )
    rejectRequest(409);
  if (!value.complete && !value.body) rejectRequest(409);
  return {
    body: value.body,
    content_type: value.content_type,
    complete: value.complete,
    status: value.status,
    ...(value.encoding === 'base64' ? { encoding: 'base64' as const } : {}),
  };
}

async function recoverOutput(
  snapshot: Record<string, unknown>,
  { model, headers, signal }: { model: string; headers: Headers; signal: AbortSignal },
) {
  const saved = readSavedResponse(snapshot.response);
  headers.set('X-OneAster-Recovery-Complete', String(saved.complete));
  if (saved.status >= 300) return savedFailure(saved, headers, snapshot.request_path === chatPath);
  if (snapshot.request_path === chatPath) return recoverChat(saved, { model, headers, signal });
  if (
    snapshot.request_path === '/pg/audio/speech' &&
    saved.encoding === 'base64' &&
    saved.complete
  ) {
    const type = saved.content_type.split(';')[0].trim();
    if (!acceptsMedia('audio', type)) rejectRequest(502);
    return binaryMediaResponse(
      { bytes: decodeBase64(saved.body, nativeResultLimit), type },
      headers,
    );
  }
  if (
    ['/pg/audio/transcriptions', '/pg/audio/translations'].includes(String(snapshot.request_path))
  ) {
    if (saved.encoding) rejectRequest(502);
    return audioTextResponse(
      new Response(saved.body, { headers: { 'Content-Type': saved.content_type } }),
      signal,
      headers,
    );
  }
  if (!/^application\/json(?:\s*;|$)/i.test(saved.content_type) || saved.encoding)
    rejectRequest(502);
  if (['/pg/images/generations', '/pg/images/edits'].includes(String(snapshot.request_path)))
    return recoverImage(saved.body, headers, signal);
  return rejectRequest(502);
}

function savedFailure(saved: SavedResponse, headers: Headers, chat: boolean) {
  const failure = classifyUpstreamFailure(saved.status, saved.encoding ? undefined : saved.body);
  if (failure.code) headers.set('X-OneAster-Playground-Error', failure.code);
  if (chat && failure.explicit) headers.set(coreErrorSourceHeader, 'core');
  return Response.json({ ok: false }, { headers, status: failure.status });
}

function recoverChat(
  saved: SavedResponse,
  { model, headers, signal }: { model: string; headers: Headers; signal: AbortSignal },
) {
  if (headers.get(recoveryStatusHeader) === 'failed') rejectRequest(409);
  return replayChat(
    new Response(saved.body, { headers: { 'Content-Type': saved.content_type } }),
    model,
    { headers, signal },
  );
}

async function recoverImage(body: string, headers: Headers, signal: AbortSignal) {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    rejectRequest(502);
  }
  if (!isRecord(value)) rejectRequest(502);
  return mediaItemsResponse(await imageItems(value.data, signal, value.result_hosts), headers);
}
