'use client';

import { useContext, useLayoutEffect, useRef, useState } from 'react';
import { ComposerDrafts, composerScope } from './reply-session';
import { onlineManager } from '@tanstack/react-query';
import { callAuthAction, type AuthError } from '../../auth';
import { useAccountQueryScope } from '../../../lib/query';
import type { SupportActions, SupportMode, SupportStatus, SupportTicket } from './support-contract';
import { invalidateSupport, useSupportDetail, type SupportDetailInitial } from './query';

interface Options {
  initial?: SupportDetailInitial;
  actions: SupportActions;
  id: string;
  mode: SupportMode;
  enabled: boolean;
}
export function useSupportConversation(options: Options) {
  const context = useConversationContext(options);
  const { resource, writing, statusError, page, ticket } = context;
  return {
    conversation: resource.data,
    initialFailure: !resource.data && !resource.isFetching ? resource.error : null,
    ticket,
    writing,
    statusPending: writing || resource.isFetching || !resource.data,
    fetching: resource.isFetching,
    paused: resource.isPaused,
    error: resource.error,
    statusError,
    reject: (error: AuthError) => context.latest.current?.resource.reject(error),
    reload: (nextPage = page, latest = false) => reload(context, { page: nextPage, latest }),
    refreshAfterWrite: (latest = false) => refreshAfterWrite(context, latest),
    changeStatus: (status: SupportStatus) => changeStatus(context, status),
  };
}
function useConversationContext(options: Options) {
  const scope = useAccountQueryScope();
  const [page, setPage] = useState(1);
  const resource = useSupportDetail(
    options.mode,
    { id: options.id, page },
    { initial: options.initial, enabled: options.enabled },
  );
  const allowed =
    options.enabled && scope.enabled && !(resource.error && deniedCommand(resource.error));
  const session = useContext(ComposerDrafts);
  useLayoutEffect(() => {
    if (!allowed && scope.owner)
      session?.drafts.delete(composerScope(scope.owner, options.mode, options.id));
  }, [allowed, scope.owner, session, options.mode, options.id]);
  const ticket = useReplyTicket(resource.data?.ticket, allowed);
  const [statusError, setStatusError] = useState<AuthError | null>(null);
  const [writing, setWriting] = useState(false);
  const lock = useRef(false);
  const active = useRef(false);
  const latest = useRef<{ enabled: boolean; resource: typeof resource } | null>(null);
  useLayoutEffect(() => {
    latest.current = { enabled: options.enabled, resource };
  });
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      latest.current = null;
    };
  }, []);
  return {
    ...options,
    scope,
    resource,
    latest,
    ticket,
    page,
    setPage,
    statusError,
    setStatusError,
    writing,
    setWriting,
    lock,
    active,
    current: scope.capture(),
  };
}
function useReplyTicket(current: SupportTicket | undefined, allowed: boolean) {
  const [lastTicket, setLastTicket] = useState<SupportTicket>();
  const retained = allowed ? (current ?? lastTicket) : undefined;
  if (retained !== lastTicket) setLastTicket(retained);
  return retained;
}

type Context = ReturnType<typeof useConversationContext>;

function isActiveConversation(context: Context) {
  return context.active.current && context.current();
}
async function reload(context: Context, input: { page: number; latest: boolean }) {
  if (!context.enabled || !isActiveConversation(context)) return;
  if (!input.latest && input.page !== context.page) {
    context.setPage(input.page);
    return;
  }
  const result = await context.resource.refresh();
  if (!isActiveConversation(context) || !input.latest || !result || result.error || !result.data)
    return;
  selectLatestPage(context, result.data.messages);
}

function selectLatestPage(context: Context, { total, size }: { total: number; size: number }) {
  context.setPage(Math.min(10000, Math.max(1, Math.ceil(total / size))));
}
async function refreshAfterWrite(context: Context, latest: boolean) {
  if (!context.latest.current?.enabled || !isActiveConversation(context)) return;
  const refreshed = invalidateSupport(context.scope, context.id);
  const result = latest ? await context.latest.current?.resource.refresh() : undefined;
  if (result?.data && !result.error && isActiveConversation(context))
    selectLatestPage(context, result.data.messages);
  await refreshed;
}
async function changeStatus(context: Context, status: SupportStatus): Promise<boolean> {
  const { resource, lock, setStatusError, setWriting, actions, id } = context;
  const conversation = resource.data;
  if (
    !conversation ||
    resource.isFetching ||
    lock.current ||
    !context.enabled ||
    !isActiveConversation(context)
  )
    return false;
  if (!onlineManager.isOnline() || !navigator.onLine) {
    setStatusError({ kind: 'network' });
    return false;
  }
  lock.current = true;
  setWriting(true);
  setStatusError(null);
  const result = await callAuthAction(() =>
    actions.status(id, { status, version: conversation.ticket.version }),
  );
  lock.current = false;
  if (!isActiveConversation(context)) return finishBackgroundStatus(context, result.ok);
  setWriting(false);
  if (!result.ok) {
    const denied = deniedCommand(result.error);
    setStatusError(denied ? null : result.error);
    context.latest.current?.resource.reject(result.error);
    if (!denied) await refreshAfterWrite(context, false);
    return false;
  }
  await refreshAfterWrite(context, false);
  return Boolean(context.latest.current?.enabled && isActiveConversation(context));
}

async function finishBackgroundStatus(context: Context, confirmed: boolean) {
  if (confirmed && context.current()) await invalidateSupport(context.scope, context.id);
  return false;
}

function deniedCommand(error: AuthError) {
  return (
    error.kind === 'unauthenticated' ||
    error.kind === 'session-changed' ||
    (error.kind === 'forbidden' && error.upstreamCode !== 'origin_denied') ||
    error.httpStatus === 404
  );
}
