'use client';

import { useState } from 'react';
import type { SupportNavigation } from './use-support-navigation';
import { ChevronRightIcon, InboxIcon, Link2Icon, RotateCcwIcon, XIcon } from 'lucide-react';
import { Button } from '../../../components/ui/button';
import { Input } from '../../../components/ui/input';
import { Select } from '../../../components/ui/select';
import { Card } from '../../../components/ui/card';
import { Table } from '../../../components/ui/table';
import { LocalTime } from '../../../components/ui/local-time';
import { TablePagination } from '../../../components/data-table/table-pagination';
import { cn } from '../../../lib/cn';
import { Link } from '../../../lib/navigation';
import { useTranslations, useFormatter } from '../../../lib/i18n';
import { useConsolePageMessages } from '../index';
import type {
  SupportMode,
  SupportQuery,
  SupportPage,
  SupportTicket,
  SupportCapabilities,
} from './support-contract';
import { supportHref } from './support-contract';
import { shortSupportId, SupportStatusBadge, SupportTypeBadge } from './support-ui';
import { supportQuerySchema } from './support-input';

interface TableProps {
  query: SupportQuery;
  data?: SupportPage<SupportTicket>;
  pending: boolean;
  mode: SupportMode;
  onChange: (query: SupportQuery) => void;
  onOpen?: SupportNavigation['navigate'];
  capabilities: Extract<SupportCapabilities, { enabled: true }>;
}

function SupportListToolbar({
  query,
  data,
  pending,
  mode,
  capabilities,
  onChange: reload,
}: TableProps) {
  const [userId, setUserId] = useState(query.user_id ?? '');
  const format = useFormatter();
  const { statuses: supportStatuses, types: supportTypes } = capabilities;
  const t = useTranslations('support');
  const analytics = useTranslations('analytics.core');
  const consoleKeys = useTranslations('console.keyPage');
  const hasFilters = Boolean(query.status ?? query.type ?? query.user_id);
  const validOwner = supportQuerySchema.shape.user_id.safeParse(userId.trim() || undefined).success;
  const statusOptions = [
    { value: 'all', label: t('allStatuses') },
    ...supportStatuses.map((value) => ({ value, label: t(`statuses.${value}`) })),
  ];
  return (
    <div className="border-b border-divider px-4 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3 sm:py-4">
        <div
          role="group"
          aria-label={t('status')}
          className="flex max-w-full items-center gap-1 overflow-x-auto rounded-xl bg-surface-low p-1 [scrollbar-width:thin]"
        >
          {statusOptions.map((option) => {
            const active = (query.status ?? 'all') === option.value;
            return (
              <button
                key={option.value}
                type="button"
                aria-pressed={active}
                onClick={() =>
                  reload({
                    ...query,
                    page: 1,
                    status: supportStatuses.find((entry) => entry === option.value),
                  })
                }
                className={cn(
                  'inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-lg px-3 text-[13px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-ring',
                  active
                    ? 'bg-card text-foreground shadow-sm'
                    : 'text-on-surface-variant hover:text-foreground',
                )}
              >
                <span>{option.label}</span>
                {active && data && (
                  <span aria-hidden="true" className="text-xs text-muted-foreground tabular-nums">
                    {format.number(data.total)}
                  </span>
                )}
              </button>
            );
          })}
        </div>
        <div className="flex flex-wrap items-center gap-2 sm:ms-auto">
          <Select
            label={t('type')}
            value={query.type ?? 'all'}
            className="min-h-10 min-w-36 rounded-xl"
            options={[
              { value: 'all', label: t('allTypes') },
              ...supportTypes.map((value) => ({ value, label: t(`types.${value}`) })),
            ]}
            onValueChange={(value) =>
              reload({ ...query, page: 1, type: supportTypes.find((entry) => entry === value) })
            }
          />
          {mode === 'admin' && (
            <form
              className="flex min-w-0 items-center gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                if (!validOwner) return;
                const trimmed = userId.trim();
                setUserId(trimmed);
                reload({ ...query, page: 1, user_id: trimmed || undefined });
              }}
            >
              <div className="relative min-w-0">
                <Input
                  aria-label={t('owner')}
                  placeholder={t('owner')}
                  value={userId}
                  aria-invalid={!validOwner}
                  onChange={(event) => setUserId(event.target.value)}
                  className="min-h-9 w-36 pe-7 text-xs"
                />
                {userId && (
                  <button
                    type="button"
                    aria-label={consoleKeys('clearSearch')}
                    onClick={() => {
                      setUserId('');
                      if (query.user_id) reload({ ...query, page: 1, user_id: undefined });
                    }}
                    className="absolute end-1.5 top-1/2 grid size-6 -translate-y-1/2 place-items-center rounded text-muted-foreground hover:text-foreground"
                  >
                    <XIcon aria-hidden="true" className="size-3.5" />
                  </button>
                )}
              </div>
              <Button
                variant="outline"
                type="submit"
                disabled={pending || !validOwner}
                className="min-h-9 px-3 text-xs"
              >
                {t('applyFilter')}
              </Button>
            </form>
          )}
          {hasFilters && (
            <Button
              variant="ghost"
              className="min-h-9 px-3 text-xs"
              onClick={() => {
                setUserId('');
                reload({ page: 1, size: query.size });
              }}
            >
              <RotateCcwIcon aria-hidden="true" className="size-3.5" />
              {analytics('resetFilters')}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

function EmptyTicketList({
  page,
  pending,
  hasFilters,
  onPage,
}: {
  page: number;
  pending: boolean;
  hasFilters: boolean;
  onPage: (page: number) => void;
}) {
  const t = useTranslations('support');
  const copy = useConsolePageMessages();
  const empty = hasFilters ? t('empty') : copy.support.noTickets;
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 px-4 py-12 text-center">
      <div className="grid size-10 place-items-center rounded-full bg-surface-low text-on-surface-variant">
        <InboxIcon aria-hidden="true" className="size-4.5" />
      </div>
      <p className="text-sm font-medium text-on-surface-variant" role="status">
        {page > 1 ? copy.tools.noRecords : empty}
      </p>
      {page > 1 && (
        <Button
          variant="outline"
          disabled={pending}
          className="h-8 min-h-8 rounded-full px-3.5 text-xs"
          onClick={() => onPage(1)}
        >
          {t('back')}
        </Button>
      )}
    </div>
  );
}

function SupportTicketRow({
  ticket,
  mode,
  query,
  onOpen,
}: Pick<TableProps, 'mode' | 'query' | 'onOpen'> & { ticket: SupportTicket }) {
  const t = useTranslations('support');
  return (
    <tr className="group relative transition-colors focus-within:bg-surface-low/60 hover:bg-surface-low/60">
      <td className="min-w-0 whitespace-normal wrap-anywhere sm:w-[48%]">
        <div className="flex min-w-0 flex-col gap-1.5">
          <Link
            id={`ticket-${ticket.id}`}
            href={supportHref(mode, ticket.id, query)}
            onClick={
              onOpen ? (event) => onOpen(event, { screen: 'detail', id: ticket.id }) : undefined
            }
            className="scroll-mt-24 text-[15px] leading-6 font-semibold text-foreground transition-colors after:absolute after:inset-0 group-hover:text-brand-secondary focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"
          >
            <bdi>{ticket.title}</bdi>
          </Link>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-on-surface-variant">
            <span dir="ltr" className="font-mono-tabular">
              {shortSupportId(ticket.id)}
            </span>
            {ticket.reference && (
              <span
                dir="ltr"
                className="inline-flex min-w-0 max-w-40 items-center gap-1 sm:max-w-60 xl:max-w-80"
              >
                <Link2Icon aria-hidden="true" className="size-3.5 shrink-0" />
                <bdi className="truncate">{ticket.reference.id}</bdi>
              </span>
            )}
            <SupportTypeBadge type={ticket.type} className="bg-transparent p-0 sm:hidden" />
            <SupportStatusBadge status={ticket.status} className="sm:hidden" />
            {mode === 'admin' && (
              <span className="md:hidden">
                {t('owner')} <bdi>{ticket.user_id}</bdi>
              </span>
            )}
            <span className="md:hidden">
              {t('updated')} <LocalTime timestamp={ticket.updated_at} precision="minute" />
            </span>
          </div>
        </div>
      </td>
      <td className="hidden sm:table-cell">
        <SupportTypeBadge
          type={ticket.type}
          className="bg-transparent px-0 text-[13px] text-on-surface-variant"
        />
      </td>
      <td className="hidden sm:table-cell">
        <SupportStatusBadge status={ticket.status} />
      </td>
      {mode === 'admin' && (
        <td className="hidden md:table-cell">
          <bdi>{ticket.user_id}</bdi>
        </td>
      )}
      <td className="hidden tabular-nums md:table-cell">
        <LocalTime timestamp={ticket.updated_at} precision="minute" />
      </td>
      <td className="text-end">
        <ChevronRightIcon
          aria-hidden="true"
          className="size-4 text-outline group-hover:text-foreground rtl:rotate-180"
        />
      </td>
    </tr>
  );
}

export function SupportTicketTable(props: TableProps) {
  const { query, data, pending, mode, onChange, onOpen } = props;
  const t = useTranslations('support');
  const analytics = useTranslations('analytics.core');
  const hasFilters = Boolean(query.status ?? query.type ?? query.user_id);
  function onPage(page: number) {
    onChange({ ...query, page });
  }
  return (
    <Card
      role="region"
      aria-label={t(mode === 'admin' ? 'manageTickets' : 'myTickets')}
      aria-busy={pending}
    >
      <SupportListToolbar {...props} />
      {data && data.items.length === 0 && (
        <EmptyTicketList
          page={data.page}
          pending={pending}
          hasFilters={hasFilters}
          onPage={onPage}
        />
      )}
      {data && data.items.length > 0 && (
        <>
          <Table className="rounded-b-[22px] [&_th]:bg-surface-low/50 [&_thead_th]:font-sans [&_thead_th]:text-xs [&_thead_th]:font-medium [&_thead_th]:tracking-normal [&_thead_th]:text-on-surface-variant [&_thead_th]:normal-case [&_td]:py-4 [&_td:first-child]:ps-4 [&_th:first-child]:ps-4 sm:[&_td:first-child]:ps-6 sm:[&_th:first-child]:ps-6 sm:[&_td:last-child]:pe-6 lg:[&_td:not(:first-child)]:ps-8 lg:[&_th:not(:first-child)]:ps-8">
            <caption className="sr-only">
              {t(mode === 'admin' ? 'manageTickets' : 'myTickets')}
            </caption>
            <thead>
              <tr>
                <th scope="col">{t('subject')}</th>
                <th scope="col" className="hidden sm:table-cell">
                  {t('type')}
                </th>
                <th scope="col" className="hidden sm:table-cell">
                  {t('status')}
                </th>
                {mode === 'admin' && (
                  <th scope="col" className="hidden md:table-cell">
                    {t('owner')}
                  </th>
                )}
                <th scope="col" className="hidden md:table-cell">
                  {t('updated')}
                </th>
                <th scope="col" className="w-10">
                  <span className="sr-only">{analytics('details')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((ticket) => (
                <SupportTicketRow
                  query={query}
                  key={ticket.id}
                  ticket={ticket}
                  mode={mode}
                  onOpen={onOpen}
                />
              ))}
            </tbody>
          </Table>
          {data.total > data.size && (
            <TablePagination
              page={data.page}
              size={data.size}
              total={String(data.total)}
              maxPage={10000}
              disabled={pending}
              onPageChange={onPage}
            />
          )}
        </>
      )}
    </Card>
  );
}
