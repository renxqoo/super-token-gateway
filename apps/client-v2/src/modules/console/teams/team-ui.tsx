'use client';

import type { ReactNode } from 'react';
import { Button } from '../../../components/ui/button';
import { Card } from '../../../components/ui/card';
import { Table } from '../../../components/ui/table';
import { Spinner } from '../../../components/ui/spinner';
import { useLocale, useTranslations } from '../../../lib/i18n';
import { CreditAmount } from '../index';
import type { AuthError } from '../../auth';

export function TeamReadState({
  error,
  pending,
  onRefresh,
}: {
  error: AuthError | null;
  pending: boolean;
  onRefresh: () => void;
}) {
  const t = useTranslations('teams');
  const auth = useTranslations('auth');
  if (error)
    return (
      <div
        className="flex flex-wrap items-center gap-3 rounded-control border p-4 text-sm"
        role="alert"
      >
        <span>{error.httpStatus === 409 ? t('conflict') : auth(`errors.${error.kind}`)}</span>
        <Button variant="outline" onClick={onRefresh}>
          {auth('retry')}
        </Button>
      </div>
    );
  return pending ? (
    <div className="flex justify-center p-8">
      <Spinner aria-label={t('loading')} />
    </div>
  ) : null;
}

export function TeamUnavailable({
  messageKey = 'unavailable',
}: {
  messageKey?: 'unavailable' | 'workspacesUnavailable';
}) {
  const t = useTranslations('teams');
  return <TeamStatusMessage>{t(messageKey)}</TeamStatusMessage>;
}

export function TeamStatusMessage({ children }: { children: ReactNode }) {
  return (
    <p
      role="status"
      className="rounded-2xl border border-border bg-card px-5 py-8 text-center text-sm text-muted-foreground"
    >
      {children}
    </p>
  );
}

export function TeamTable({
  columns,
  children,
  footer,
  empty,
}: {
  columns: string[];
  children: ReactNode;
  footer?: ReactNode;
  empty?: boolean;
}) {
  const t = useTranslations('teams');
  return (
    <Card className="ambient-card overflow-hidden rounded-[22px] border-0">
      <Table className="[&_tfoot_td]:border-t [&_tfoot_td]:border-b-0 [&_tfoot_td]:bg-surface-low [&_tfoot_td]:font-medium [&_tfoot_td]:text-foreground [&_tfoot_th]:border-t [&_tfoot_th]:border-b-0 [&_tfoot_th]:bg-surface-low [&_tfoot_th]:font-medium [&_tfoot_th]:text-foreground">
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column} scope="col">
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {empty ? (
            <tr>
              <td className="py-8 text-center" colSpan={columns.length}>
                {t('empty')}
              </td>
            </tr>
          ) : (
            children
          )}
        </tbody>
        {!empty && footer && <tfoot>{footer}</tfoot>}
      </Table>
    </Card>
  );
}

export function TeamPagination({
  page,
  hasMore,
  onChange,
}: {
  page: number;
  hasMore: boolean;
  onChange: (page: number) => void;
}) {
  const t = useTranslations('console.pagination');
  const locale = useLocale();
  if (page === 1 && !hasMore) return null;
  return (
    <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
      <Button variant="outline" disabled={page <= 1} onClick={() => onChange(page - 1)}>
        {t('previous')}
      </Button>
      <span aria-live="polite" className="px-2 text-sm">
        {new Intl.NumberFormat(locale).format(page)}
      </span>
      <Button
        variant="outline"
        disabled={!hasMore || page >= 10000}
        onClick={() => onChange(page + 1)}
      >
        {t('next')}
      </Button>
    </div>
  );
}

export function TeamCredit({ value }: { value: string | null }) {
  const t = useTranslations('teams');
  return value === null ? (
    <span>{t('notProvisioned')}</span>
  ) : (
    <CreditAmount micro={value} fractionDigits={4} />
  );
}

export function TeamMetrics({ entries }: { entries: { label: string; value: ReactNode }[] }) {
  return (
    <dl className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      {entries.map(({ label, value }) => (
        <Card key={label} className="rounded-[20px] p-5 ambient-card">
          <dt className="font-mono-tabular text-[11px] font-semibold tracking-wider text-text-tertiary uppercase">
            {label}
          </dt>
          <dd className="font-mono-tabular mt-2 text-2xl font-bold tracking-tight text-foreground">
            {value}
          </dd>
        </Card>
      ))}
    </dl>
  );
}
