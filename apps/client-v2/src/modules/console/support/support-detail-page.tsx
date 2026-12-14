'use client';

import { useLayoutEffect, useRef } from 'react';
import { LockIcon, SearchXIcon, WrenchIcon } from 'lucide-react';
import { toast } from '../../../components/ui/toast';
import { Card } from '../../../components/ui/card';
import { useTranslations } from '../../../lib/i18n';
import type { AuthError } from '../../auth';
import type {
  SupportActions,
  SupportCapabilities,
  SupportMode,
  SupportStatus,
} from './support-contract';
import { SupportHeader, type SupportBackLink } from './support-header';
import { SupportError, supportErrorKey } from './support-error';
import { SupportComposer } from './support-composer';
import { SupportTicketSummary, SupportMessages, SupportEvents } from './support-conversation-view';
import { useSupportConversation } from './use-support-conversation';
import type { SupportDetailInitial } from './query';
import { SupportQueryFeedback } from './support-query-feedback';
import { SupportStatePanel } from './support-ui';

function detailErrorIcon(error: AuthError) {
  if (error.httpStatus === 404) return <SearchXIcon aria-hidden="true" className="size-5" />;
  if (error.kind === 'forbidden') return <LockIcon aria-hidden="true" className="size-5" />;
  return <WrenchIcon aria-hidden="true" className="size-5" />;
}

export function SupportDetail({
  initial,
  capabilities,
  actions,
  id,
  mode,
  back,
}: {
  initial?: SupportDetailInitial;
  capabilities: Extract<SupportCapabilities, { enabled: true }>;
  actions: SupportActions;
  id: string;
  mode: SupportMode;
  back: SupportBackLink;
}) {
  const t = useTranslations('support');
  const teams = useTranslations('teams');
  const state = useSupportConversation({ initial, actions, id, mode, enabled: true });
  const { conversation, ticket, fetching, writing } = state;
  const messages = conversation?.messages;
  const start = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const destination = useRef<'start' | 'end' | null>(null);
  useLayoutEffect(() => {
    if (fetching || !destination.current) return;
    if (state.error) {
      destination.current = null;
      return;
    }
    if (!messages) return;
    const last = Math.min(10000, Math.max(1, Math.ceil(messages.total / messages.size)));
    if (destination.current === 'end' && messages.page < last) return;
    const target = destination.current === 'start' ? start : end;
    destination.current = null;
    target.current?.scrollIntoView?.({ block: 'start' });
  }, [messages, fetching, state.error]);

  async function handleStatusChange(status: SupportStatus) {
    if (await state.changeStatus(status)) toast.add({ title: teams('saved'), type: 'success' });
  }
  const failure = state.initialFailure;
  return (
    <>
      <SupportHeader
        mode={mode}
        back={back}
        refresh={{ pending: fetching, run: () => void state.reload() }}
      />
      {state.error && !failure && <SupportError error={state.error} recover={false} />}
      {state.statusError && <SupportError error={state.statusError} />}
      {failure && (
        <SupportStatePanel
          icon={detailErrorIcon(failure)}
          title={t(supportErrorKey(failure) ?? 'errors.unavailable')}
          role="alert"
          tone="destructive"
        />
      )}
      {!ticket && <SupportQueryFeedback fetching={fetching} paused={state.paused} />}
      {ticket && (
        <Card role="region" aria-label={t('conversation')}>
          <SupportTicketSummary
            ticket={ticket}
            mode={mode}
            statuses={capabilities.statuses}
            pending={state.statusPending}
            onStatus={(status) => void handleStatusChange(status)}
          />
          {messages && messages.events.length > 0 && <SupportEvents events={messages.events} />}
          <div ref={start} className="scroll-mt-24 border-t border-divider px-4 sm:px-7">
            <SupportQueryFeedback fetching={!messages && fetching} paused={state.paused} />
            {messages && (
              <SupportMessages
                messages={messages}
                pending={fetching}
                onPage={(page) => {
                  destination.current = 'start';
                  void state.reload(page);
                }}
                onLatest={() => {
                  destination.current = 'end';
                  void state.reload(1, true);
                }}
                onReject={state.reject}
              />
            )}
          </div>
          <div ref={end} className="scroll-mt-48 border-t border-divider">
            {ticket.status === 'closed' && (
              <div
                role="status"
                className="mx-4 mt-5 flex items-center gap-2 rounded-xl bg-surface-low p-3 text-sm text-on-surface-variant sm:mx-7"
              >
                <LockIcon aria-hidden="true" className="size-4 shrink-0" />
                <span>{t('errors.closed')}</span>
              </div>
            )}
            <SupportComposer
              capabilities={capabilities}
              actions={actions}
              ticketId={id}
              mode={mode}
              disabled={writing}
              closed={ticket.status === 'closed'}
              onSuccess={() => {
                toast.add({ title: t('replySuccess'), type: 'success' });
                destination.current = 'end';
                void state.refreshAfterWrite(true);
              }}
              onReject={state.reject}
              onConflict={() => void state.refreshAfterWrite()}
            />
          </div>
        </Card>
      )}
    </>
  );
}
