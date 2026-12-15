import 'server-only';
import { createDeadline } from '../../../lib/async';
import { generationTimeoutMs } from '../../../lib/generation-deadlines';
import type { AuthenticatedAccess } from '../../auth/server';
import { maxMediaBytes, videoTaskId } from '../contract';
import { nativeRequest } from '../native-request';
import { observeAudio } from './audio.server';
import { createCore, type Core } from './core.server';
import { rejectRequest } from './errors.server';
import type { PlaygroundInput } from './input.server';
import { readMedia } from './media.server';
import { binaryMediaResponse } from './media-result.server';
import { validateVideoReceipt, videoReceiptSigner } from './video-receipt.server';

type VideoInput = Extract<PlaygroundInput, { kind: 'video' }>;

export async function startVideo(core: Core, input: VideoInput, access: AuthenticatedAccess) {
  const sign = videoReceiptSigner(access, input.model);
  const result = await core.json('/pg/videos', {
    body: JSON.parse(nativeRequest(input).body),
  });
  if (
    typeof result.id !== 'string' ||
    !videoTaskId.test(result.id) ||
    typeof result.status !== 'string'
  )
    rejectRequest(502);
  return { taskId: result.id, proof: sign(result.id) };
}

export async function observeVideo(
  request: Request,
  access: AuthenticatedAccess,
  headers: Headers,
) {
  const url = new URL(request.url);
  const operation = url.searchParams.get('video');
  const model = url.searchParams.get('model');
  if (!operation || !videoTaskId.test(operation) || !model || model.length > 255) rejectRequest();
  const rawKind = url.searchParams.get('kind');
  if (rawKind !== null && rawKind !== 'audio' && rawKind !== 'video') rejectRequest();
  const kind = rawKind ?? 'video';
  validateVideoReceipt(access, { operation, model, kind }, url.searchParams.get('proof'));
  if (kind === 'audio') {
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(generationTimeoutMs)]);
    return observeAudio(createCore(access, signal), operation, headers);
  }
  const path = `/pg/videos/${operation}`;
  const deadline = createDeadline(20_000, { signal: request.signal });
  let status: string;
  try {
    status = await readVideoStatus(createCore(access, deadline.signal), { operation, model, path });
  } catch (error) {
    request.signal.throwIfAborted();
    if (deadline.signal.aborted || error instanceof TypeError) rejectRequest(504);
    throw error;
  } finally {
    deadline.dispose();
  }
  if (['queued', 'pending', 'in_progress', 'processing'].includes(status))
    return new Response(null, { status: 202, headers });
  if (!['completed', 'succeeded'].includes(status)) rejectRequest(502);
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(generationTimeoutMs)]);
  const media = await readMedia(createCore(access, signal), `${path}/content`, {
    kind: 'video',
    maximum: maxMediaBytes,
  }).catch((error: unknown) => {
    request.signal.throwIfAborted();
    if (signal.aborted || error instanceof TypeError) rejectRequest(504);
    throw error;
  });
  return binaryMediaResponse(media, headers);
}

async function readVideoStatus(
  core: Core,
  { operation, model, path }: { operation: string; model: string; path: string },
) {
  const task = await core.json(path);
  if (
    task.id !== operation ||
    (task.model !== undefined && task.model !== model) ||
    typeof task.status !== 'string'
  )
    rejectRequest(502);
  return task.status.toLowerCase();
}
