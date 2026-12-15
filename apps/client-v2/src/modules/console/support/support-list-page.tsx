'use client';

import { useEffect, useRef } from 'react';
import { PlusIcon } from 'lucide-react';
import { ButtonLink } from '../../../components/ui/button-link';
import { useTranslations } from '../../../lib/i18n';
import { supportHref, type SupportMode, type SupportCapabilities } from './support-contract';
import { SupportTicketTable } from './support-list-view';
import type { SupportNavigation } from './use-support-navigation';
import { SupportHeader } from './support-header';
import { SupportError } from './support-error';
import { useSupportList, type SupportListInitial } from './query';
import { SupportQueryFeedback } from './support-query-feedback';

export function SupportList({
  mode,
  canManage,
  initial,
  navigation,
  interactive,
  capabilities,
}: {
  mode: SupportMode;
  canManage: boolean;
  initial?: SupportListInitial;
  navigation: SupportNavigation;
  interactive: boolean;
  capabilities: Extract<SupportCapabilities, { enabled: true }>;
}) {
  const t = useTranslations('support');
  const { query, filter, navigate } = navigation;
  const resource = useSupportList(mode, query, { initial });
  const { data, isFetching } = resource;
  const positioned = useRef(false);
  useEffect(() => {
    if (!data || positioned.current) return;
    const { hash } = window.location;
    if (!hash.startsWith('#ticket-')) return;
    const row = document.getElementById(hash.slice(1));
    if (!row) return;
    positioned.current = true;
    row.focus({ preventScroll: true });
    row.scrollIntoView?.({ block: 'nearest' });
  }, [data]);
  return (
    <>
      <SupportHeader
        mode={mode}
        canManage={canManage}
        refresh={{ pending: isFetching, run: () => void resource.refresh() }}
      >
        {mode === 'user' && (
          <ButtonLink
            href={supportHref(mode, 'new', query)}
            onClick={interactive ? (event) => navigate(event, { screen: 'new' }) : undefined}
            className="h-10 rounded-full bg-inverse-surface px-5 text-sm font-semibold text-surface-lowest hover:opacity-90"
          >
            <PlusIcon aria-hidden="true" className="size-4" />
            {t('newTicket')}
          </ButtonLink>
        )}
      </SupportHeader>
      {resource.error && <SupportError error={resource.error} recover={false} />}
      <SupportQueryFeedback fetching={!data && isFetching} paused={resource.isPaused} />
      <SupportTicketTable
        key={query.user_id}
        query={query}
        data={data}
        pending={isFetching}
        mode={mode}
        capabilities={capabilities}
        onChange={filter}
        onOpen={interactive ? navigate : undefined}
      />
    </>
  );
}
