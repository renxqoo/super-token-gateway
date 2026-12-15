'use client';

import type { MouseEventHandler, ReactNode } from 'react';
import { ArrowLeftIcon } from 'lucide-react';
import { ButtonLink } from '../../../components/ui/button-link';
import { RefreshButton } from '../../../components/ui/refresh-button';
import { ConsolePageHeading } from '../index';
import { useTranslations } from '../../../lib/i18n';
import type { SupportMode } from './support-contract';
import { supportHref } from './support-contract';

export interface SupportBackLink {
  href: string;
  onClick: MouseEventHandler<HTMLAnchorElement>;
}

export function SupportHeader({
  mode,
  canManage,
  back,
  refresh,
  children,
}: {
  mode: SupportMode;
  canManage?: boolean;
  back?: SupportBackLink;
  refresh?: { pending: boolean; run: () => void };
  children?: ReactNode;
}) {
  const t = useTranslations('support');
  const reload = refresh && (
    <RefreshButton
      variant="outline"
      size="icon"
      pending={refresh.pending}
      aria-label={t('refresh')}
      title={t('refresh')}
      onClick={refresh.run}
      className="size-10 rounded-full border-divider bg-card text-on-surface-variant hover:text-foreground"
    />
  );
  if (back)
    return (
      <div className="flex items-center justify-between gap-3">
        <ButtonLink
          {...back}
          variant="ghost"
          className="-ms-3 h-10 px-3 text-sm font-medium text-on-surface-variant hover:text-foreground"
        >
          <ArrowLeftIcon aria-hidden="true" className="size-4 rtl:rotate-180" />
          {t('back')}
        </ButtonLink>
        {reload}
      </div>
    );
  return (
    <ConsolePageHeading title={t(mode === 'admin' ? 'manageTickets' : 'title')}>
      {canManage && (
        <ButtonLink
          href={supportHref(mode === 'admin' ? 'user' : 'admin')}
          variant="outline"
          className="h-10 rounded-full border-divider bg-card px-4 text-sm"
        >
          {t(mode === 'admin' ? 'myTickets' : 'manageTickets')}
        </ButtonLink>
      )}
      {reload}
      {children}
    </ConsolePageHeading>
  );
}
