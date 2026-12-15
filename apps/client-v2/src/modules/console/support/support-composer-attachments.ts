import type { Dispatch, RefObject, SetStateAction } from 'react';
import { callAuthAction, type AuthError, type AuthUser } from '../../auth';
import type { ComposerSession } from './reply-session';
import { uploadScreenshot } from './support-attachment-client';
import type {
  SupportActions,
  SupportCapabilities,
  SupportIntent,
  SupportUpload,
} from './support-contract';

export interface ComposerAttachmentState {
  uploads: (SupportUpload & { name: string })[];
  uploading: File | null;
  removingId: string | null;
  uploadError: AuthError | null;
  intent: SupportIntent | null;
  ready: boolean;
}

interface AttachmentMutationContext<TState extends ComposerAttachmentState> {
  owner: Pick<AuthUser, 'id' | 'issuer'>;
  capabilities: Extract<SupportCapabilities, { enabled: true }>;
  actions: SupportActions;
  disabled: boolean;
  closed: boolean;
  state: TState;
  setState: Dispatch<SetStateAction<TState>>;
  active: RefObject<boolean>;
  submitLock: RefObject<boolean>;
  attachmentLock: RefObject<boolean>;
  uploadRequest: RefObject<AbortController | null>;
  uploadsRef: RefObject<(SupportUpload & { name: string })[]>;
  current: () => boolean;
  onReject?: (error: AuthError) => void;
}

function cannotMutateAttachments<TState extends ComposerAttachmentState>(
  context: AttachmentMutationContext<TState>,
) {
  return (
    !context.current() ||
    context.disabled ||
    context.closed ||
    !context.state.ready ||
    context.state.intent !== null ||
    context.submitLock.current ||
    context.attachmentLock.current
  );
}

function rejectAttachment<TState extends ComposerAttachmentState>(
  context: AttachmentMutationContext<TState>,
  error: AuthError,
) {
  if (error.kind === 'unauthenticated' || error.kind === 'session-changed')
    context.onReject?.(error);
}

function invalidFile(
  file: File,
  currentCount: number,
  capabilities: Extract<SupportCapabilities, { enabled: true }>,
) {
  return (
    currentCount >= capabilities.max_attachments ||
    !capabilities.attachment_mime_types.includes(file.type) ||
    file.size === 0 ||
    file.size > capabilities.max_attachment_bytes
  );
}

export async function uploadComposerFiles<TState extends ComposerAttachmentState>(
  context: AttachmentMutationContext<TState>,
  files: readonly File[],
) {
  if (files.length === 0 || cannotMutateAttachments(context)) return;
  const { capabilities, setState, attachmentLock, active, uploadRequest, uploadsRef } = context;
  let currentCount = uploadsRef.current.length;
  attachmentLock.current = true;
  try {
    for (const file of files) {
      if (!active.current || !context.current()) return;
      if (invalidFile(file, currentCount, capabilities)) {
        setState((previous) => ({
          ...previous,
          uploading: null,
          uploadError: { kind: 'validation', upstreamCode: 'support_invalid_image' },
        }));
        return;
      }
      const controller = new AbortController();
      uploadRequest.current = controller;
      setState((previous) => ({ ...previous, uploading: file, uploadError: null }));
      const result = await uploadScreenshot(context.owner, file, controller.signal);
      if (!active.current || controller.signal.aborted || !context.current()) return;
      uploadRequest.current = null;
      if (!result.ok) {
        rejectAttachment(context, result.error);
        setState((previous) => ({ ...previous, uploading: null, uploadError: result.error }));
        return;
      }
      currentCount += 1;
      setState((previous) => ({
        ...previous,
        uploading: null,
        uploads: [...previous.uploads, { ...result.data, name: file.name }],
      }));
    }
  } finally {
    attachmentLock.current = false;
  }
}

export async function removeComposerUpload<TState extends ComposerAttachmentState>(
  context: AttachmentMutationContext<TState>,
  id: string,
  { session, draftKey }: { session: ComposerSession | null; draftKey: string },
) {
  if (cannotMutateAttachments(context)) return;
  context.attachmentLock.current = true;
  context.setState((previous) => ({ ...previous, removingId: id, uploadError: null }));
  const request = callAuthAction(() => context.actions.removeUpload(id));
  if (session) {
    const removal = request.then((result) => {
      session.removals.delete(draftKey);
      if (!context.current() || (!result.ok && result.error.httpStatus !== 404)) return null;
      const draft = session.drafts.get(draftKey);
      if (draft)
        session.drafts.set(draftKey, {
          ...draft,
          uploads: draft.uploads.filter((item) => item.id !== id),
        });
      return id;
    });
    session.removals.set(draftKey, removal);
  }
  const result = await request;
  context.attachmentLock.current = false;
  if (!context.active.current || !context.current()) return;
  if (!result.ok) rejectAttachment(context, result.error);
  if (result.ok || result.error.httpStatus === 404)
    context.setState((previous) => ({
      ...previous,
      removingId: null,
      uploads: previous.uploads.filter((item) => item.id !== id),
    }));
  else
    context.setState((previous) => ({
      ...previous,
      removingId: null,
      uploadError: result.error,
    }));
}
