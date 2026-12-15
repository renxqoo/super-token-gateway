'use client';

import { useRef, useState } from 'react';
import {
  ArrowDownIcon,
  ArrowRightIcon,
  ChevronDownIcon,
  HeadsetIcon,
  HistoryIcon,
  Link2Icon,
  UserRoundIcon,
} from 'lucide-react';
import { Button } from '../../../components/ui/button';
import { CloseTicketDialog } from './close-ticket-dialog';
import { Select } from '../../../components/ui/select';
import { LocalTime } from '../../../components/ui/local-time';
import { TablePagination } from '../../../components/data-table/table-pagination';
import { cn } from '../../../lib/cn';
import { useTranslations, useFormatter } from '../../../lib/i18n';
import { useConsolePageMessages } from '../index';
import {
  type SupportMode,
  type SupportConversation,
  type SupportStatus,
  type SupportTicket,
} from './support-contract';
import type { AuthError } from '../../auth';
import { SupportScreenshot } from './support-screenshot';
import {
  shortSupportId,
  SupportCopyButton,
  SupportStatusBadge,
  SupportTypeBadge,
} from './support-ui';

export function SupportTicketSummary({
  ticket,
  mode,
  statuses,
  pending,
  onStatus,
}: {
  ticket: SupportTicket;
  mode: SupportMode;
  statuses: SupportStatus[];
  pending: boolean;
  onStatus: (status: SupportStatus) => void;
}) {
  const t = useTranslations('support');
  const [confirm, setConfirm] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const canClose = ticket.status !== 'closed' && statuses.includes('closed');
  const canReopen =
    (ticket.status === 'closed' || ticket.status === 'resolved') && statuses.includes('open');
  return (
    <header className="space-y-3 p-4 sm:p-7 sm:pb-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <SupportStatusBadge status={ticket.status} />
          <SupportTypeBadge type={ticket.type} className="bg-transparent p-0" />
          <SupportCopyButton
            value={ticket.id}
            display={shortSupportId(ticket.id)}
            label={shortSupportId(ticket.id)}
            className="border-0 bg-transparent px-1"
          />
        </div>
        {mode === 'admin' ? (
          <Select
            label={t('changeStatus')}
            value={ticket.status}
            disabled={pending}
            options={statuses.map((value) => ({ value, label: t(`statuses.${value}`) }))}
            onValueChange={(value) => {
              const next = statuses.find((entry) => entry === value);
              if (next && next !== ticket.status) onStatus(next);
            }}
          />
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            {canReopen && (
              <Button
                variant="outline"
                disabled={pending}
                onClick={() => onStatus('open')}
                className="rounded-full text-xs"
              >
                {t('reopen')}
              </Button>
            )}
            {canClose && (
              <>
                <Button
                  ref={trigger}
                  variant="outline"
                  disabled={pending}
                  onClick={() => setConfirm(true)}
                  className="rounded-full text-xs"
                >
                  {t('close')}
                </Button>
                <CloseTicketDialog
                  open={confirm}
                  pending={pending}
                  closeTrigger={trigger}
                  onOpenChange={setConfirm}
                  onConfirm={() => {
                    setConfirm(false);
                    onStatus('closed');
                  }}
                />
              </>
            )}
          </div>
        )}
      </div>
      <h1 className="font-heading text-2xl leading-tight font-bold tracking-tight text-foreground wrap-anywhere sm:text-[28px]">
        <bdi>{ticket.title}</bdi>
      </h1>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs leading-5 text-on-surface-variant">
        <span>
          {t('created')} <LocalTime timestamp={ticket.created_at} precision="minute" />
        </span>
        <span>
          {t('updated')} <LocalTime timestamp={ticket.updated_at} precision="minute" />
        </span>
        <span className="inline-flex items-center gap-1.5">
          {t('owner')}{' '}
          <SupportCopyButton
            value={ticket.user_id}
            label={t('owner')}
            className="border-0 bg-transparent px-0"
          />
        </span>
      </div>
      {ticket.reference && (
        <div className="flex min-w-0 items-center gap-2 text-xs text-on-surface-variant">
          <Link2Icon aria-hidden="true" className="size-3.5 shrink-0" />
          <span className="shrink-0">{t(ticket.reference.type)}</span>
          <SupportCopyButton
            value={ticket.reference.id}
            label={t(ticket.reference.type)}
            className="border-0 bg-secondary-container/40 text-on-secondary-container"
          />
        </div>
      )}
    </header>
  );
}

export function SupportMessages({
  messages,
  pending,
  onPage,
  onLatest,
  onReject,
}: {
  messages: SupportConversation['messages'];
  pending: boolean;
  onPage: (page: number) => void;
  onLatest: () => void;
  onReject: (error: AuthError) => void;
}) {
  const t = useTranslations('support');
  const format = useFormatter();
  const paged = messages.total > messages.size;
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3 pt-5">
        <h2 className="flex items-center gap-2 text-base font-semibold text-foreground">
          {t('conversation')}
          <span className="text-sm font-normal text-muted-foreground tabular-nums">
            {format.number(messages.total)}
          </span>
        </h2>
        {(paged || messages.items.length > 3) && (
          <Button
            variant="ghost"
            disabled={pending}
            onClick={onLatest}
            className="min-h-9 rounded-full px-3 text-xs"
          >
            <ArrowDownIcon aria-hidden="true" className="size-3.5" />
            {t('latest')}
          </Button>
        )}
      </div>
      <div className="divide-y divide-divider">
        {messages.items.map((message) => {
          const isAdmin = message.author_role === 'admin';
          return (
            <article key={message.id} className="flex items-start gap-3 py-5 sm:gap-4">
              <span
                aria-hidden="true"
                className={cn(
                  'grid size-8 shrink-0 place-items-center rounded-full sm:size-9',
                  isAdmin
                    ? 'bg-brand-secondary text-white dark:text-primary-foreground'
                    : 'bg-surface-container text-on-surface-variant',
                )}
              >
                {isAdmin ? (
                  <HeadsetIcon className="size-4" />
                ) : (
                  <UserRoundIcon className="size-4" />
                )}
              </span>
              <div className="min-w-0 flex-1 space-y-2">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span
                    className={cn(
                      'text-sm font-semibold',
                      isAdmin ? 'text-brand-secondary' : 'text-foreground',
                    )}
                  >
                    {t(isAdmin ? 'admin' : 'user')}
                  </span>
                  <span className="text-xs text-on-surface-variant tabular-nums">
                    <LocalTime timestamp={message.created_at} precision="minute" />
                  </span>
                </div>
                <p
                  dir="auto"
                  className="text-sm leading-6 whitespace-pre-wrap text-foreground wrap-anywhere"
                >
                  {message.content}
                </p>
                {message.attachments.length > 0 && (
                  <div className="flex flex-wrap items-start gap-3 pt-1">
                    {message.attachments.map((attachment) => (
                      <SupportScreenshot
                        key={attachment.id}
                        attachment={attachment}
                        onReject={onReject}
                      />
                    ))}
                  </div>
                )}
              </div>
            </article>
          );
        })}
      </div>
      {paged && (
        <TablePagination
          page={messages.page}
          size={messages.size}
          total={String(messages.total)}
          maxPage={10000}
          disabled={pending}
          onPageChange={onPage}
        />
      )}
    </>
  );
}
export function SupportEvents({ events }: { events: SupportConversation['messages']['events'] }) {
  const t = useTranslations('support');
  const copy = useConsolePageMessages().tools;
  const [open, setOpen] = useState(false);
  return (
    <div className="px-4 pb-4 sm:px-7">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((previous) => !previous)}
        className="-ms-2 flex items-center gap-2 rounded-lg px-2 py-2 text-start text-xs font-medium text-on-surface-variant transition-colors hover:bg-surface-subtle/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
      >
        <span className="inline-flex items-center gap-2">
          <HistoryIcon aria-hidden="true" className="size-4 text-muted-foreground" />
          <span>{t('recentEvents')}</span>
          <span className="inline-flex min-h-5 items-center rounded-full border border-border bg-secondary px-2 text-xs text-muted-foreground tabular-nums">
            {events.length}
          </span>
        </span>
        <ChevronDownIcon
          aria-hidden="true"
          className={cn(
            'size-4 text-muted-foreground transition-transform duration-200',
            open && 'rotate-180',
          )}
        />
      </button>
      {open && (
        <div className="mt-2 rounded-xl bg-surface-low p-4">
          {events.length === 0 ? (
            <p className="text-xs text-muted-foreground">{copy.noRecords}</p>
          ) : (
            <ol className="space-y-3">
              {events.map((event) => {
                const changed =
                  event.previous_status !== null && event.previous_status !== event.new_status;
                return (
                  <li
                    key={event.version}
                    className="flex flex-wrap items-center justify-between gap-2 text-xs"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-foreground">
                        {t(event.actor_role === 'admin' ? 'admin' : 'user')}
                      </span>
                      <span aria-hidden="true" className="text-muted-foreground">
                        ·
                      </span>
                      {changed && event.previous_status ? (
                        <span className="inline-flex flex-wrap items-center gap-1.5">
                          <SupportStatusBadge
                            status={event.previous_status}
                            className="px-2 py-0 text-[11px]"
                          />
                          <ArrowRightIcon
                            aria-hidden="true"
                            className="size-3 text-muted-foreground rtl:rotate-180"
                          />
                          <SupportStatusBadge
                            status={event.new_status}
                            className="px-2 py-0 text-[11px]"
                          />
                        </span>
                      ) : (
                        <SupportStatusBadge
                          status={event.new_status}
                          className="px-2 py-0 text-[11px]"
                        />
                      )}
                    </div>
                    <span className="text-muted-foreground">
                      <LocalTime timestamp={event.created_at} />
                    </span>
                  </li>
                );
              })}
            </ol>
          )}
        </div>
      )}
    </div>
  );
}
