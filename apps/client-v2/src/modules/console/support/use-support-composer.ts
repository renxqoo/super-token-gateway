'use client';

import {
  useEffectEvent,
  useContext,
  useLayoutEffect,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
  type RefObject,
} from 'react';
import { callAuthAction, type AuthError, type AuthResult, type AuthUser } from '../../auth';
import { onlineManager } from '@tanstack/react-query';
import { useAccountQueryScope } from '../../../lib/query';
import { createUuid } from '../../../lib/create-uuid';
import { invalidateSupport } from './query';
import {
  ComposerDrafts,
  composerDraftKey,
  clearRejectedIntent,
  restoreInput,
  trackSubmission,
  type ComposerSession,
} from './reply-session';
import { readSupportIntent, saveSupportIntent } from './support-intent-storage';
import { validateSupportDraft, type SupportFieldErrors } from './support-composer-validation';
import {
  removeComposerUpload,
  uploadComposerFiles,
  type ComposerAttachmentState,
} from './support-composer-attachments';
import type {
  SupportActions,
  SupportCapabilities,
  SupportIntent,
  SupportMutation,
  SupportReference,
  SupportType,
  SupportUpload,
} from './support-contract';

interface ComposerState extends ComposerAttachmentState {
  type: SupportType;
  title: string;
  content: string;
  reference?: SupportReference | null;
  fieldErrors: SupportFieldErrors;
  submitting: boolean;
  error: AuthError | null;
}

export interface ComposerOptions {
  scope: string;
  owner: Pick<AuthUser, 'id' | 'issuer'>;
  capabilities: Extract<SupportCapabilities, { enabled: true }>;
  actions: SupportActions;
  ticketId?: string;
  initialTitle?: string;
  initialContent?: string;
  initialType?: SupportType;
  initialReference?: SupportReference;
  referenceHint?: SupportReference;
  disabled: boolean;
  closed: boolean;
  onSuccess: (result: SupportMutation) => void;
  onConflict?: () => void;
  onReject?: (error: AuthError) => void;
}
interface ComposerContext extends ComposerOptions {
  session: ComposerSession | null;
  state: ComposerState;
  setState: Dispatch<SetStateAction<ComposerState>>;
  active: RefObject<boolean>;
  submitLock: RefObject<boolean>;
  attachmentLock: RefObject<boolean>;
  uploadRequest: RefObject<AbortController | null>;
  uploadsRef: RefObject<(SupportUpload & { name: string })[]>;
  current: () => boolean;
  onConfirmed: (id: string) => void;
}
function emptyComposer(options: ComposerOptions): ComposerState {
  return {
    type:
      options.initialType ??
      (options.capabilities.types.includes('other')
        ? 'other'
        : (options.capabilities.types[0] ?? 'other')),
    title: options.initialTitle ?? '',
    content: options.initialContent ?? '',
    uploads: [],
    uploading: null,
    removingId: null,
    uploadError: null,
    fieldErrors: {},
    intent: null,
    ready: false,
    submitting: false,
    error: null,
  };
}
function isComposerDirty(state: ComposerState, initialContent?: string) {
  if (state.intent !== null || state.uploads.length > 0) return true;
  if (state.title.trim().length > 0) return true;
  return state.content.trim().length > 0 && state.content !== (initialContent ?? '');
}
function deriveFlags(state: ComposerState, options: ComposerOptions) {
  const attachmentBusy = Boolean(state.uploading ?? state.removingId);
  const pending = state.submitting || attachmentBusy;
  const locked =
    options.disabled || options.closed || state.submitting || !state.ready || state.intent !== null;
  const canUpload =
    !locked && !attachmentBusy && state.uploads.length < options.capabilities.max_attachments;
  const canSubmit =
    !options.disabled && !pending && state.ready && (!options.closed || state.intent !== null);
  return {
    pending,
    attachmentBusy,
    locked,
    canUpload,
    canSubmit,
    dirty: isComposerDirty(state, options.initialContent),
  };
}
function useComposerLifecycle(
  options: ComposerOptions,
  session: ComposerSession | null,
  setState: Dispatch<SetStateAction<ComposerState>>,
) {
  const { scope, ticketId, onSuccess } = options;
  const draftKey = composerDraftKey(options);
  const active = useRef(false);
  const uploadRequest = useRef<AbortController | null>(null);
  const onSent = useEffectEvent(onSuccess);
  useLayoutEffect(() => {
    active.current = true;
    let cancelled = false;
    const pending = session?.pending.get(scope);
    const removal = session?.removals.get(draftKey);
    async function restore() {
      const [confirmed, removed] = await Promise.all([pending, removal]);
      const sent = confirmed?.draftKey === draftKey ? confirmed.data : null;
      if (cancelled) return;
      const saved = readSupportIntent(scope);
      const intent =
        saved && (ticketId ? 'content' in saved.input : 'description' in saved.input)
          ? saved
          : null;
      setState((previous) => ({
        ...previous,
        ready: true,
        intent,
        ...(removed && { uploads: previous.uploads.filter((item) => item.id !== removed) }),
        ...(sent && !intent ? { title: '', content: '', uploads: [], reference: null } : {}),
      }));
      if (sent && !intent) onSent(sent);
    }
    void restore();
    return () => {
      cancelled = true;
      stopComposer(active, uploadRequest);
    };
  }, [scope, ticketId, session, setState, draftKey]);
  return { active, uploadRequest };
}
function useComposerDraft(options: ComposerOptions) {
  const session = useContext(ComposerDrafts);
  const key = composerDraftKey(options);
  const [draft, setState] = useState<ComposerState>(() => ({
    ...emptyComposer(options),
    ...session?.drafts.get(key),
  }));
  useLayoutEffect(() => {
    if (!session || !draft.ready) return;
    const { type, title, content, reference, uploads } = draft;
    if (!options.ticketId || content || uploads.length > 0)
      session.drafts.set(key, { type, title, content, reference, uploads });
    else session.drafts.delete(key);
  }, [session, key, options.ticketId, draft]);
  return [draft, setState, session] as const;
}
export function useSupportComposer(options: ComposerOptions) {
  const accountScope = useAccountQueryScope();
  const [draft, setState, session] = useComposerDraft(options);
  const state = {
    ...draft,
    reference:
      draft.reference === undefined ? options.initialReference : (draft.reference ?? undefined),
  };
  const submitLock = useRef(false);
  const attachmentLock = useRef(false);
  const uploadsRef = useRef(state.uploads);
  useEffect(() => {
    uploadsRef.current = state.uploads;
  }, [state.uploads]);
  const { active, uploadRequest } = useComposerLifecycle(options, session, setState);
  const context: ComposerContext = {
    ...options,
    session,
    state,
    setState,
    active,
    submitLock,
    attachmentLock,
    uploadRequest,
    uploadsRef,
    current: accountScope.capture(),
    onConfirmed: (id) => void invalidateSupport(accountScope, id),
  };
  const flags = deriveFlags(state, options);
  return {
    state: { ...state, pending: flags.pending },
    reject: options.onReject,
    attachmentBusy: flags.attachmentBusy,
    locked: flags.locked,
    canUpload: flags.canUpload,
    canSubmit: flags.canSubmit,
    dirty: flags.dirty,
    change: (patch: Partial<Pick<ComposerState, 'type' | 'title' | 'content' | 'reference'>>) =>
      setState((previous) => changeFields(previous, patch)),
    submit: () => submit(context),
    uploadMany: (files: readonly File[]) => uploadComposerFiles(context, files),
    remove: (id: string) =>
      removeComposerUpload(context, id, { session, draftKey: composerDraftKey(context) }),
    startNew: () => startNew(context),
  };
}
function changeFields(
  previous: ComposerState,
  patch: Partial<Pick<ComposerState, 'type' | 'title' | 'content' | 'reference'>>,
) {
  const fieldErrors = { ...previous.fieldErrors };
  if ('title' in patch) delete fieldErrors.title;
  if ('content' in patch) delete fieldErrors.content;
  if ('reference' in patch || 'type' in patch) delete fieldErrors.reference;
  const normalizedPatch =
    'reference' in patch
      ? {
          ...patch,
          reference: patch.reference
            ? { type: patch.reference.type, id: patch.reference.id }
            : null,
        }
      : patch;
  return { ...previous, ...normalizedPatch, fieldErrors };
}
function prepareIntent(
  context: ComposerContext,
): AuthResult<SupportIntent> & { fieldErrors?: SupportFieldErrors } {
  const { state, ticketId } = context;
  if (state.intent) return { ok: true, data: state.intent };
  const attachment_ids = state.uploads.map((item) => item.id);
  const reference =
    state.type === 'generation' && state.reference
      ? { type: state.reference.type, id: state.reference.id }
      : undefined;
  const raw = ticketId
    ? { content: state.content, attachment_ids }
    : {
        type: state.type,
        title: state.title,
        description: state.content,
        ...(reference ? { reference } : {}),
        attachment_ids,
      };
  const parsed = validateSupportDraft(raw, Boolean(ticketId), context.capabilities);
  if (!parsed.ok) return parsed;
  const intent = { key: createUuid(), input: parsed.data };
  if (!saveSupportIntent(context.scope, intent))
    return {
      ok: false,
      error: { kind: 'validation', upstreamCode: 'support_draft_storage_unavailable' },
    };
  return { ok: true, data: intent };
}
function canStartSubmit(context: ComposerContext) {
  const { state, disabled, closed, submitLock, attachmentLock } = context;
  return (
    !submitLock.current &&
    !attachmentLock.current &&
    !disabled &&
    (Boolean(state.intent) || !closed) &&
    state.ready &&
    context.current()
  );
}
function completeSubmission(context: ComposerContext, data: SupportMutation) {
  saveSupportIntent(context.scope, null);
  context.session?.drafts.delete(composerDraftKey(context));
  context.setState((previous) => ({
    ...previous,
    intent: null,
    submitting: false,
    content: '',
    title: '',
    uploads: [],
    reference: null,
    uploadError: null,
  }));
  context.onSuccess(data);
}
async function submit(context: ComposerContext): Promise<SupportFieldErrors | null> {
  if (!canStartSubmit(context)) return null;
  const { submitLock, active, setState, actions, ticketId } = context;
  if (!onlineManager.isOnline() || !navigator.onLine) {
    setState((previous) => ({ ...previous, error: { kind: 'network' } }));
    return null;
  }
  const prepared = prepareIntent(context);
  if (!prepared.ok) {
    const fieldErrors = prepared.fieldErrors ?? {};
    const hasFieldErrors = Object.keys(fieldErrors).length > 0;
    setState((previous) => ({
      ...previous,
      fieldErrors,
      error: hasFieldErrors ? null : prepared.error,
    }));
    return hasFieldErrors ? fieldErrors : null;
  }
  const intent = prepared.data;
  submitLock.current = true;
  setState((previous) => ({
    ...previous,
    submitting: true,
    error: null,
    fieldErrors: {},
  }));
  const request = callAuthAction(() =>
    ticketId ? actions.reply(ticketId, intent) : actions.create(intent),
  );
  if (context.session)
    trackSubmission(context.session, {
      draftKey: composerDraftKey(context),
      onConfirmed: context.onConfirmed,
      scope: context.scope,
      key: intent.key,
      request,
      shouldReconcile: () => !active.current && context.current(),
    });
  const result = await request;
  submitLock.current = false;
  if (!active.current || !context.current()) return null;
  if (!result.ok) {
    context.onReject?.(result.error);
    handleSubmissionError(context, intent, result.error);
    return null;
  }
  completeSubmission(context, result.data);
  return null;
}
function handleSubmissionError(context: ComposerContext, intent: SupportIntent, error: AuthError) {
  if (error.httpStatus === 409 && error.upstreamCode !== 'support_idempotency_conflict')
    context.onConflict?.();
  const cleared = clearRejectedIntent(context.scope, error);
  context.setState((previous) => ({
    ...previous,
    submitting: false,
    error,
    ...(cleared ? { ...restoreInput(intent), intent: null } : { intent }),
  }));
}
function startNew(context: ComposerContext) {
  if (
    !context.state.intent ||
    context.submitLock.current ||
    !saveSupportIntent(context.scope, null)
  )
    return;
  const draft = restoreInput(context.state.intent);
  context.setState((previous) => ({
    ...previous,
    ...draft,
    intent: null,
    uploads: [],
    error: null,
    uploadError: null,
    fieldErrors: {},
  }));
}
function stopComposer(active: RefObject<boolean>, request: RefObject<AbortController | null>) {
  active.current = false;
  request.current?.abort();
}
