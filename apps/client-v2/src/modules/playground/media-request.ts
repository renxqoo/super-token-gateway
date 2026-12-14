'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  acceptedVideoTask,
  observeVideoTask,
  uploadMediaReferences,
  MediaUploadError,
  type MediaOptions,
} from './media-protocol';
import {
  createRequestLifecycle,
  createSubmission,
  forgetSubmission,
  recoverSubmission,
  restoreSubmission,
  sendSubmission,
} from './request-recovery';
import {
  isSettingField,
  operations,
  recoveryStatusHeader,
  type SettingField,
  submissionTarget,
  type PlaygroundModel,
  type MediaKind,
  type PlaygroundIdentity,
} from './contract';
import { creationEvent, emitCreationEvent } from './creation-source';
import { generation, readMediaOutputs, revoke, type Generation } from './media-response';
import { useGenerationConfirmationCapture } from './generation-confirmation';

export type { Generation } from './media-response';
export type { MediaOptions } from './media-protocol';
export type FailureMessage =
  | 'preflight'
  | 'refresh'
  | 'modelChanged'
  | 'invalid'
  | 'unavailable'
  | 'signInAgain'
  | 'balance'
  | 'denied'
  | 'limited'
  | 'failed'
  | 'uncertain'
  | 'notFound';
export function failureMessage(status: number, code?: string | null): FailureMessage {
  for (const message of [
    'preflight',
    'refresh',
    'modelChanged',
    'invalid',
    'unavailable',
    'uncertain',
    'notFound',
  ] as const) {
    if (code === message) return message;
  }
  if (status === 401 || status === 409) return 'signInAgain';
  if (code === 'balance') return 'balance';
  if (code === 'keyQuota') return 'denied';
  if (status === 402) return 'unavailable';
  if ([403, 404, 422].includes(status)) return 'denied';
  if ([400, 413, 415].includes(status)) return 'invalid';
  if (status === 429) return 'limited';
  return 'failed';
}
type VideoObservation = Awaited<ReturnType<typeof acceptedVideoTask>> & { prompt: string };
export function responseField(response: Response) {
  const value = response.headers.get('X-OneAster-Playground-Field');
  return isSettingField(value) ? value : undefined;
}
interface MediaLifecycle {
  creation: boolean;
  model: PlaygroundModel;
  session: ReturnType<typeof createRequestLifecycle>;
  setVideo: (video?: VideoObservation) => void;
  setIdentifier: (value?: string) => void;
  captureConfirmation: ReturnType<typeof useGenerationConfirmationCapture>;
}

interface MediaSessionOptions {
  owner?: PlaygroundIdentity | null;
  creation?: boolean;
}

function useMediaLifecycle(
  model: PlaygroundModel,
  kind: MediaKind,
  { creation = false, owner }: MediaSessionOptions,
) {
  const captureConfirmation = useGenerationConfirmationCapture(model, kind);
  const [video, setVideo] = useState<VideoObservation>();
  const [identifier, setIdentifier] = useState<string>();
  const [lifecycle, setLifecycle] = useState<MediaLifecycle>(() => ({
    creation,
    model,
    session: createRequestLifecycle(owner ? restoreSubmission(owner, model.id) : undefined),
    setVideo,
    setIdentifier,
    captureConfirmation,
  }));
  function discardVideo() {
    setIdentifier(undefined);
    forgetMediaRequest(lifecycle, owner);
    setLifecycle((previous) => ({ ...previous }));
  }
  return { lifecycle, identifier, video, discardVideo };
}

export function useMediaRequest(
  kind: MediaKind,
  model: PlaygroundModel,
  sessionOptions: MediaSessionOptions = {},
) {
  const session = useMediaLifecycle(model, kind, sessionOptions);
  const { lifecycle, identifier, video, discardVideo } = session;
  const { perform, ...state } = useMediaObservation(kind);
  function run(identity: PlaygroundIdentity, prompt: string, options: MediaOptions) {
    return perform(
      prompt,
      (signal) => submitObservedMedia(lifecycle, identity, { prompt, options, signal }),
      mediaCompletion(lifecycle, identity),
    );
  }
  function resume(identity: PlaygroundIdentity) {
    if (!video && !lifecycle.session.record()) return Promise.resolve();
    return perform(
      video?.prompt ?? '',
      (signal) => recoverObservedMedia(lifecycle, identity, { video, signal }),
      mediaCompletion(lifecycle, identity),
    );
  }
  useMediaRecovery(lifecycle, sessionOptions.owner, perform);
  return {
    ...state,
    identifier: identifier ?? lifecycle.session.record()?.requestId,
    run,
    resume,
    clearError: () => {
      if (!lifecycle.session.record()) state.clearError();
    },
    discardVideo,
    hasVideo: Boolean(video ?? (lifecycle.session.record() && state.error)),
    hasRecovery: Boolean(lifecycle.session.record() && state.error),
  };
}

function mediaCompletion(lifecycle: MediaLifecycle, identity: PlaygroundIdentity) {
  const confirm = lifecycle.captureConfirmation();
  return () => completeMedia(lifecycle, identity, confirm);
}

function completeMedia(
  lifecycle: MediaLifecycle,
  identity: PlaygroundIdentity,
  confirm: (identity: PlaygroundIdentity) => void,
) {
  const submission = lifecycle.session.original() ?? lifecycle.session.record();
  if (submission?.creationSource)
    emitCreationEvent(
      creationEvent('generation_result', submission.creationSource, {
        intentId: submission.intentId,
        requestId: submission.requestId,
      }),
    );
  confirm(identity);
  forgetMediaRequest(lifecycle, identity);
}

function forgetMediaRequest(lifecycle: MediaLifecycle, identity?: PlaygroundIdentity | null) {
  lifecycle.setVideo(undefined);
  lifecycle.session.forget();
  if (identity) forgetSubmission(identity, lifecycle.model.id);
}

function useMediaRecovery(
  lifecycle: MediaLifecycle,
  owner: PlaygroundIdentity | null | undefined,
  perform: ReturnType<typeof useMediaObservation>['perform'],
) {
  const restoring = useRef(false);
  const ownerId = owner?.id;
  const issuer = owner?.issuer;
  useEffect(() => {
    if (!ownerId || !issuer || !lifecycle.session.record()) return;
    if (!lifecycle.session.beginRestore() && !restoring.current) return;
    restoring.current = true;
    const identity = { id: ownerId, issuer };
    const confirm = lifecycle.captureConfirmation();
    void perform(
      '',
      (signal) => recoverObservedMedia(lifecycle, identity, { signal }),
      () => {
        confirm(identity);
        forgetMediaRequest(lifecycle, identity);
      },
    );
  }, [ownerId, issuer, lifecycle, perform]);
}

async function submitObservedMedia(
  lifecycle: MediaLifecycle,
  identity: PlaygroundIdentity,
  context: { prompt: string; options: MediaOptions; signal: AbortSignal },
) {
  const { prompt, options, signal } = context;
  lifecycle.setVideo(undefined);
  lifecycle.setIdentifier(undefined);
  const references = await uploadMediaReferences(
    { model: lifecycle.model, identity, options },
    signal,
  );
  signal.throwIfAborted();
  const submission = createSubmission(
    identity,
    {
      ...submissionTarget(lifecycle.model, options.operation),
      ...(options.operation === operations.transcribe || options.operation === operations.translate
        ? {}
        : { prompt }),
      settings: options.fields ?? {},
      ...(options.creationSource ? { creationSource: options.creationSource } : {}),
      ...(references.length > 0 ? { references } : {}),
    },
    options.operation.startsWith('audio.') ? options.files : [],
  );
  lifecycle.session.retain(submission);
  const response = await sendSubmission(identity, submission, signal);
  if (response.status !== 202) lifecycle.setIdentifier(submission.requestId);
  return finishObservedMedia(lifecycle, identity, { response, prompt, signal });
}
async function recoverObservedMedia(
  lifecycle: MediaLifecycle,
  identity: PlaygroundIdentity,
  context: { video?: VideoObservation; signal: AbortSignal },
) {
  const { video, signal } = context;
  const prompt = video?.prompt ?? '';
  const restoredCreation = lifecycle.creation && !lifecycle.session.original();
  if (video) {
    const response = await observeVideoTask({ identity, model: lifecycle.model, ...video }, signal);
    const checkMetadata = response.status === 403 || (restoredCreation && response.status === 502);
    if (!checkMetadata || !lifecycle.session.record())
      return finishObservedMedia(lifecycle, identity, { response, prompt: video.prompt, signal });
    await response.body?.cancel();
    if (response.status === 403) lifecycle.setVideo(undefined);
  }
  const record = lifecycle.session.record();
  if (!record) throw new Error('Missing original request');
  const response = await recoverSubmission(identity, record, {
    signal,
    stopOnMediaFailure: restoredCreation,
  });
  signal.throwIfAborted();
  lifecycle.setIdentifier(record.requestId);
  if (restoredCreation && response.headers.get(recoveryStatusHeader) === 'failed') {
    forgetMediaRequest(lifecycle, identity);
    void response.body?.cancel().catch(() => {});
    return null;
  }
  return finishObservedMedia(lifecycle, identity, { response, prompt, signal });
}
async function finishObservedMedia(
  lifecycle: MediaLifecycle,
  identity: PlaygroundIdentity,
  context: { response: Response; prompt: string; signal: AbortSignal },
) {
  let { response } = context;
  const { prompt, signal } = context;
  if (response.status === 202) {
    const receipt = await acceptedVideoTask(response);
    signal.throwIfAborted();
    lifecycle.setIdentifier(receipt.taskId);
    lifecycle.setVideo({ ...receipt, prompt });
    response = await observeVideoTask({ identity, model: lifecycle.model, ...receipt }, signal);
  }
  return response;
}

type MediaResponse = (signal: AbortSignal) => Promise<Response | null>;
function useMediaObservation(kind: MediaKind) {
  const active = useRef<AbortController | null>(null);
  const assets = useRef<Generation[]>([]);
  const [items, setItems] = useState<readonly Generation[]>([]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<FailureMessage | 'stopped' | null>(null);
  const [field, setField] = useState<SettingField | undefined>();
  useEffect(
    () => () => {
      active.current?.abort();
      active.current = null;
      revoke(assets.current);
      assets.current = [];
    },
    [],
  );
  const perform = useCallback(
    (prompt: string, respond: MediaResponse, complete: () => void) =>
      observeMedia(
        { active, assets, kind, setItems, setPending, setError, setField },
        { prompt, respond, complete },
      ),
    [kind],
  );
  function stop() {
    if (!active.current) return;
    active.current.abort();
    active.current = null;
    setPending(false);
    setError('stopped');
    setField(undefined);
  }
  return {
    items,
    pending,
    error,
    field,
    perform,
    cancelDraft: stop,
    stop,
    clearError: () => {
      setError(null);
      setField(undefined);
    },
  };
}
interface ObservationState {
  active: React.RefObject<AbortController | null>;
  assets: React.RefObject<Generation[]>;
  kind: MediaKind;
  setItems: (items: Generation[]) => void;
  setPending: (pending: boolean) => void;
  setError: (error: FailureMessage | null) => void;
  setField: (field: SettingField | undefined) => void;
}
async function observeMedia(
  state: ObservationState,
  context: {
    prompt: string;
    respond: MediaResponse;
    complete: () => void;
  },
) {
  const { active, assets, setItems, setPending, setError, setField } = state;
  if (active.current) return;
  const controller = new AbortController();
  active.current = controller;
  revoke(assets.current);
  assets.current = [];
  setItems([]);
  setPending(true);
  setError(null);
  setField(undefined);
  try {
    const response = await context.respond(controller.signal);
    if (response) await acceptMediaResponse(state, { ...context, response, controller });
  } catch (error_) {
    if (active.current === controller)
      setError(
        error_ instanceof MediaUploadError ? failureMessage(error_.status, error_.code) : 'failed',
      );
  } finally {
    if (active.current === controller) {
      active.current = null;
      setPending(false);
    }
  }
}
async function acceptMediaResponse(
  state: ObservationState,
  context: {
    response: Response;
    controller: AbortController;
    prompt: string;
    complete: () => void;
  },
) {
  const { response, controller, prompt, complete } = context;
  const { active, assets, setItems, setError, setField, kind } = state;
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    if (active.current === controller) {
      setError(
        failureMessage(response.status, response.headers.get('X-OneAster-Playground-Error')),
      );
      setField(responseField(response));
    }
    return;
  }
  const outputs = await readMediaOutputs(kind, response);
  if (active.current !== controller || controller.signal.aborted) return;
  assets.current = outputs.map((output) => generation(prompt, output));
  setItems(assets.current);
  if (response.headers.get('X-OneAster-Recovery-Complete') === 'false') setError('uncertain');
  else complete();
}
