'use client';

import { createContext } from 'react';
import { accountSessionStorageScope } from '../../../lib/account-session-storage';
import type { AuthError } from '../../auth';
import type { ComposerAttachmentState } from './support-composer-attachments';
import type {
  SupportActions,
  SupportMode,
  SupportIntent,
  SupportMutation,
  SupportReference,
  SupportType,
} from './support-contract';
import { readSupportIntent, saveSupportIntent } from './support-intent-storage';

interface ComposerDraft {
  title: string;
  type: SupportType;
  reference?: SupportReference | null;
  content: string;
  uploads: ComposerAttachmentState['uploads'];
}

export function composerScope(
  owner: { id: string; issuer?: string },
  mode: SupportMode,
  id?: string,
) {
  return `${accountSessionStorageScope(owner)}support:${mode}:${id ?? 'new'}`;
}

export function clearRejectedIntent(scope: string, error: AuthError) {
  const uncertain =
    [
      'network',
      'timeout',
      'invalid-response',
      'aborted',
      'unauthenticated',
      'session-changed',
    ].includes(error.kind) ||
    (error.httpStatus ?? 0) >= 500 ||
    error.upstreamCode === 'support_idempotency_conflict';
  return error.upstreamCode !== 'origin_denied' && !uncertain && saveSupportIntent(scope, null);
}

export function composerDraftKey({
  scope,
  referenceHint,
}: {
  scope: string;
  referenceHint?: SupportReference;
}) {
  return referenceHint ? `${scope}:${referenceHint.type}:${referenceHint.id}` : scope;
}

export function restoreInput(intent: SupportIntent): Partial<ComposerDraft> {
  if ('description' in intent.input)
    return {
      content: intent.input.description,
      type: intent.input.type,
      title: intent.input.title,
      reference: intent.input.reference ?? null,
    };
  return { content: intent.input.content };
}

export function createComposerSession() {
  return {
    drafts: new Map<string, ComposerDraft>(),
    removals: new Map<string, Promise<string | null>>(),
    pending: new Map<string, Promise<{ draftKey: string; data: SupportMutation } | null>>(),
  };
}
export type ComposerSession = ReturnType<typeof createComposerSession>;
export const ComposerDrafts = createContext<ComposerSession | null>(null);

export function trackSubmission(
  session: ComposerSession,
  {
    scope,
    draftKey,
    onConfirmed,
    key,
    request,
    shouldReconcile,
  }: {
    scope: string;
    draftKey: string;
    onConfirmed: (id: string) => void;
    key: string;
    request: ReturnType<SupportActions['reply']>;
    shouldReconcile: () => boolean;
  },
) {
  const pending = request.then((result) => {
    if (session.pending.get(scope) !== pending) return null;
    session.pending.delete(scope);
    if (!shouldReconcile() || readSupportIntent(scope)?.key !== key) return null;
    if (!result.ok) {
      clearRejectedIntent(scope, result.error);
      return null;
    }
    session.drafts.delete(draftKey);
    saveSupportIntent(scope, null);
    onConfirmed(result.data.ticket.id);
    return { draftKey, data: result.data };
  });
  session.pending.set(scope, pending);
}
