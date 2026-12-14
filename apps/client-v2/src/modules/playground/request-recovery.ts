'use client';

import { delay } from '../../lib/async';
import { fetchPageApi } from '../../lib/page-language';

import { accountSessionStorageScope } from '../../lib/account-session-storage';
import { isRecord } from '../../lib/validation';
import {
  chatPath,
  coreErrorSourceHeader,
  identityHeaders,
  playgroundPath,
  recoveryStatusHeader,
  type PlaygroundIdentity,
} from './contract';
import { creationEvent, emitCreationEvent, creationSourceSchema } from './creation-source';
import { nativeRequest, type NativeInput } from './native-request';

export interface SubmissionRecord {
  intentId: string;
  requestId?: string;
  model: string;
  path: string;
  createdAt: number;
  creationSource?: NativeInput['creationSource'];
}
export interface Submission extends SubmissionRecord {
  payload: string;
  files: File[];
}

function storageKey(identity: PlaygroundIdentity, model: string) {
  return `${accountSessionStorageScope(identity)}playground:${encodeURIComponent(model)}`;
}

function retainSubmission(identity: PlaygroundIdentity, record: SubmissionRecord) {
  try {
    sessionStorage.setItem(
      storageKey(identity, record.model),
      JSON.stringify({
        intentId: record.intentId,
        requestId: record.requestId,
        model: record.model,
        path: record.path,
        createdAt: record.createdAt,
      }),
    );
  } catch {
    return;
  }
}

export function restoreSubmission(
  identity: PlaygroundIdentity,
  model: string,
): SubmissionRecord | undefined {
  try {
    const value: unknown = JSON.parse(
      sessionStorage.getItem(storageKey(identity, model)) ?? 'null',
    );
    if (
      !isRecord(value) ||
      value.model !== model ||
      typeof value.intentId !== 'string' ||
      !/^[\da-f-]{36}$/.test(value.intentId) ||
      typeof value.path !== 'string' ||
      !value.path.startsWith('/pg/') ||
      typeof value.createdAt !== 'number' ||
      (value.requestId !== undefined &&
        (typeof value.requestId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(value.requestId)))
    )
      return undefined;
    return {
      intentId: value.intentId,
      requestId: typeof value.requestId === 'string' ? value.requestId : undefined,
      model,
      path: value.path,
      createdAt: value.createdAt,
    };
  } catch {
    return undefined;
  }
}

export function forgetSubmission(identity: PlaygroundIdentity, model: string) {
  try {
    sessionStorage.removeItem(storageKey(identity, model));
  } catch {
    return;
  }
}

export function createSubmission(
  identity: PlaygroundIdentity,
  input: NativeInput,
  files: File[] = [],
): Submission {
  const native = nativeRequest(input);
  const submission = {
    intentId: crypto.randomUUID(),
    model: input.expectedModelId,
    path: native.path,
    createdAt: Date.now(),
    creationSource: input.creationSource,
    payload: JSON.stringify({ ...input, nativeBody: native.body }),
    files: [...files],
  };
  retainSubmission(identity, submission);
  if (input.creationSource)
    emitCreationEvent(
      creationEvent('generation_submitted', input.creationSource, {
        intentId: submission.intentId,
      }),
    );
  return submission;
}

function submissionBody(submission: Submission) {
  if (submission.files.length === 0) return submission.payload;
  const form = new FormData();
  form.append('payload', submission.payload);
  for (const file of submission.files) form.append('reference', file, file.name);
  return form;
}

export async function sendSubmission(
  identity: PlaygroundIdentity,
  submission: Submission,
  signal: AbortSignal,
) {
  const headers = new Headers(identityHeaders(identity));
  headers.set('Idempotency-Key', submission.intentId);
  if (submission.files.length === 0) headers.set('Content-Type', 'application/json');
  try {
    const response = await fetchPageApi(playgroundPath, {
      method: 'POST',
      headers,
      body: submissionBody(submission),
      signal,
      redirect: 'error',
    });
    checkCancellation(response, signal);
    captureResponse(identity, submission, response);
    if (response.headers.get(coreErrorSourceHeader) === 'core') return response;
    const code = response.headers.get('X-OneAster-Playground-Error') ?? '';
    if (response.status === 409 && !['modelChanged', 'refresh'].includes(code)) {
      void response.body?.cancel().catch(() => {});
      return await recoverSubmission(identity, submission, { signal });
    }
    if ([502, 503, 504].includes(response.status) && !['preflight', 'unavailable'].includes(code)) {
      void response.body?.cancel().catch(() => {});
      return await recoverSubmission(identity, submission, { signal });
    }
    return response;
  } catch (error) {
    signal.throwIfAborted();
    if (!(error instanceof TypeError)) throw error;
    return recoverSubmission(identity, submission, { signal });
  }
}

function captureResponse(
  identity: PlaygroundIdentity,
  submission: SubmissionRecord,
  response: Response,
) {
  captureRequestId(identity, submission, response.headers.get('X-OneAster-Request-ID'));
}

function captureRequestId(
  identity: PlaygroundIdentity,
  submission: SubmissionRecord,
  requestId: unknown,
) {
  if (typeof requestId === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(requestId)) {
    submission.requestId = requestId;
    updateRetainedSubmission(identity, submission);
  }
}

export async function recoverSubmission(
  identity: PlaygroundIdentity,
  submission: SubmissionRecord,
  { signal, stopOnMediaFailure = false }: { signal: AbortSignal; stopOnMediaFailure?: boolean },
) {
  const query = recoveryQuery(submission);
  const read = (result = false) =>
    fetchPageApi(`${playgroundPath}?${query}${result ? '&result=1' : ''}`, {
      headers: identityHeaders(identity),
      signal,
      redirect: 'error',
      cache: 'no-store',
    });
  for (;;) {
    signal.throwIfAborted();
    const response = await read();
    checkCancellation(response, signal);
    captureResponse(identity, submission, response);
    if (!response.ok) {
      if ([401, 403].includes(response.status)) return response;
      void response.body?.cancel().catch(() => {});
      return recoveryFeedback(response.status === 404 ? 'notFound' : 'uncertain');
    }
    const snapshot: unknown = await response.json();
    signal.throwIfAborted();
    if (!isRecoverySnapshot(snapshot)) return recoveryFeedback('uncertain');
    captureRequestId(identity, submission, snapshot.request_id);
    const source = creationSourceSchema.safeParse(snapshot.creation_source);
    if (source.success) submission.creationSource = source.data;
    if (snapshot.status === 'running') {
      await delay(3000, signal);
      continue;
    }
    if (mediaFailureEndsRecovery(snapshot, stopOnMediaFailure)) return recoveryFeedback('failed');
    if (submission.path === chatPath && snapshot.status === 'failed')
      return readFailedChat(snapshot.result_available === true, read, signal);
    if (!hasSavedOutput(snapshot)) return recoveryFeedback('uncertain');
    const result = await read(true);
    checkCancellation(result, signal);
    captureResponse(identity, submission, result);
    return result;
  }
}

function isRecoverySnapshot(value: unknown): value is Record<string, unknown> & { status: string } {
  return isRecord(value) && typeof value.status === 'string';
}

function mediaFailureEndsRecovery(snapshot: Record<string, unknown>, stopOnMediaFailure: boolean) {
  if (!stopOnMediaFailure) return false;
  return snapshot.task_status_url
    ? snapshot.task_status === 'FAILURE'
    : snapshot.status === 'failed';
}

async function readFailedChat(
  available: boolean,
  read: (result: boolean) => Promise<Response>,
  signal: AbortSignal,
) {
  if (available) {
    const result = await read(true).catch(() => null);
    if (result) {
      checkCancellation(result, signal);
      if (!result.ok && result.headers.get(recoveryStatusHeader) === 'failed') return result;
      void result.body?.cancel().catch(() => {});
    }
  }
  signal.throwIfAborted();
  return recoveryFeedback('failed');
}

function updateRetainedSubmission(identity: PlaygroundIdentity, submission: SubmissionRecord) {
  const retained = restoreSubmission(identity, submission.model);
  if (!retained || retained.intentId === submission.intentId)
    retainSubmission(identity, submission);
}

function recoveryFeedback(code: 'failed' | 'uncertain' | 'notFound') {
  return Response.json(
    { ok: false },
    {
      status: 409,
      headers: {
        ...(code === 'failed'
          ? { [recoveryStatusHeader]: code }
          : { 'X-OneAster-Playground-Error': code }),
        'Cache-Control': 'private, no-store',
      },
    },
  );
}

export function recoveryCompleteness(response: Response) {
  return response.headers.get('X-OneAster-Recovery-Complete');
}

function hasSavedOutput(snapshot: Record<string, unknown>) {
  return (
    snapshot.result_available === true ||
    (typeof snapshot.task_status_url === 'string' &&
      /^\/pg\/(?:videos|tasks)\/[A-Za-z0-9_-]{1,256}$/.test(snapshot.task_status_url))
  );
}

export function createRequestLifecycle(saved?: SubmissionRecord) {
  let record = saved;
  let original: Submission | undefined;
  let started = false;
  return {
    record: () => record,
    original: () => original,
    retain: (submission: Submission) => {
      record = submission;
      original = submission;
      started = true;
    },
    forget: () => {
      record = undefined;
      original = undefined;
    },
    beginRestore: () => {
      if (!record || started) return false;
      started = true;
      return true;
    },
  };
}

function checkCancellation(response: Response, signal: AbortSignal) {
  if (!signal.aborted) return;
  void response.body?.cancel().catch(() => {});
  signal.throwIfAborted();
}

function recoveryQuery(submission: SubmissionRecord) {
  return new URLSearchParams({
    model: submission.model,
    ...(submission.requestId ? { request: submission.requestId } : { intent: submission.intentId }),
  });
}
