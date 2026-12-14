'use client';
import { createDeadline, delay } from '../../lib/async';
import { generationTimeoutMs } from '../../lib/generation-deadlines';
import { fetchPageApi } from '../../lib/page-language';
import type { CreationSource } from './creation-source';

import { referenceSchema } from './reference-contract';
import { isRecord } from '../../lib/validation';
import {
  identityHeaders,
  playgroundPath,
  submissionTarget,
  videoTaskId,
  type PlaygroundModel,
  type PlaygroundIdentity,
  type PlaygroundOperation,
  type UploadedReference,
} from './contract';

export interface MediaOptions {
  creationSource?: CreationSource;
  operation: PlaygroundOperation;
  fields?: Record<string, string | number | boolean | undefined>;
  files?: File[];
  referenceRoles?: UploadedReference['role'][];
}

export async function uploadMediaReferences(
  context: { model: PlaygroundModel; identity: PlaygroundIdentity; options: MediaOptions },
  signal: AbortSignal,
) {
  const { model, identity, options } = context;
  if (options.operation.startsWith('audio.')) return [];
  const results: UploadedReference[] = [];
  for (const [index, file] of (options.files ?? []).entries()) {
    signal.throwIfAborted();
    const role =
      options.referenceRoles?.[index] ??
      (options.operation === 'video.image-to-video' ? 'first_frame' : 'reference');
    const form = new FormData();
    form.set('payload', JSON.stringify({ ...submissionTarget(model, options.operation), role }));
    form.set('reference', file, file.name);
    const response = await fetchPageApi(
      `${playgroundPath}/references`,
      {
        method: 'POST',
        headers: identityHeaders(identity),
        body: form,
        signal,
        redirect: 'error',
      },
      model.locale,
    );
    if (!response.ok)
      throw new MediaUploadError(
        response.status,
        response.headers.get('X-OneAster-Playground-Error'),
      );
    const data: unknown = await response.json();
    signal.throwIfAborted();
    const parsed = referenceSchema.safeParse(isRecord(data) ? data.reference : null);
    if (!parsed.success || parsed.data.role !== role) throw new MediaUploadError(502);
    results.push(parsed.data);
  }
  return results;
}

export class MediaUploadError extends Error {
  constructor(
    readonly status: number,
    readonly code?: string | null,
  ) {
    super('Reference upload failed');
  }
}

export async function acceptedVideoTask(
  response: Response,
): Promise<{ taskId: string; proof: string; kind?: 'audio' | 'video' }> {
  const receipt: unknown = await response.json();
  if (
    !isRecord(receipt) ||
    typeof receipt.taskId !== 'string' ||
    !videoTaskId.test(receipt.taskId) ||
    typeof receipt.proof !== 'string' ||
    receipt.proof.length > 100 ||
    (receipt.kind !== undefined && receipt.kind !== 'video' && receipt.kind !== 'audio')
  )
    throw new Error('Invalid media task');
  if (receipt.kind === 'audio' || receipt.kind === 'video')
    return { taskId: receipt.taskId, proof: receipt.proof, kind: receipt.kind };
  return { taskId: receipt.taskId, proof: receipt.proof };
}

export async function observeVideoTask(
  context: {
    identity: PlaygroundIdentity;
    model: PlaygroundModel;
    taskId: string;
    proof: string;
    kind?: 'audio' | 'video';
  },
  cancellation: AbortSignal,
) {
  const { identity, model, taskId, proof, kind } = context;
  const query = new URLSearchParams({
    video: taskId,
    model: model.id,
    proof,
    ...(kind ? { kind } : {}),
  });
  const read = (signal: AbortSignal) =>
    fetchPageApi(
      `${playgroundPath}?${query}`,
      { headers: identityHeaders(identity), redirect: 'error', signal },
      model.locale,
    );
  if (kind === 'audio') return read(cancellation);
  const deadline = createDeadline(generationTimeoutMs);
  const signal = AbortSignal.any([cancellation, deadline.signal]);
  try {
    for (;;) {
      signal.throwIfAborted();
      const response = await read(signal).catch((error: unknown) => {
        if (!(error instanceof TypeError)) throw error;
        return null;
      });
      if (!signal.aborted && response && !continueVideoObservation(response)) return response;
      void response?.body?.cancel().catch(() => {});
      await delay(3000, signal);
    }
  } catch (error) {
    cancellation.throwIfAborted();
    if (!signal.aborted) throw error;
    return new Response(null, {
      status: 504,
      headers: { 'X-OneAster-Playground-Error': 'uncertain' },
    });
  } finally {
    deadline.dispose();
  }
}

function continueVideoObservation(response: Response) {
  return (
    [202, 504, 524].includes(response.status) ||
    (response.status === 503 && !response.headers.has('X-OneAster-Playground-Error'))
  );
}
