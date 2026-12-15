'use client';

import { Card } from '../../components/ui/card';
import { Skeleton } from '../../components/ui/skeleton';
import { Table } from '../../components/ui/table';
import { useTranslations } from '../../lib/i18n';
import { ConsolePageHeading } from './console-page-heading';

function TableSkeleton({ columns, toolbar = false }: { columns: string[]; toolbar?: boolean }) {
  return (
    <Card className="overflow-hidden">
      {toolbar && <FilterSkeleton />}
      <Table className="[&_th]:bg-surface-subtle/60 [&_td]:px-5 [&_td]:py-5 [&_th]:px-5">
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column} scope="col">
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody aria-hidden="true">
          {Array.from({ length: 5 }, (_, row) => (
            <tr key={row} className="last:[&_td]:border-0">
              {columns.map((column, index) => (
                <td key={column}>
                  <Skeleton className={index === 0 ? 'h-4 w-24' : 'h-4 min-w-16'} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </Table>
    </Card>
  );
}

function FilterSkeleton() {
  return (
    <div
      aria-hidden="true"
      className="flex flex-col gap-3 border-b p-4 sm:flex-row sm:flex-wrap sm:p-5"
    >
      <Skeleton className="h-11 sm:min-w-48 sm:flex-[1.3]" />
      <Skeleton className="h-11 sm:min-w-48 sm:flex-1" />
      <Skeleton className="h-11 sm:w-40" />
      <div className="flex gap-2 sm:ms-auto">
        <Skeleton className="h-11 w-28 flex-1 sm:flex-none" />
        <Skeleton className="h-11 w-20 flex-1 sm:flex-none" />
      </div>
    </div>
  );
}

function BalanceSkeleton() {
  const t = useTranslations('billing.live');
  return (
    <Card className="p-5">
      <p className="text-xs text-muted-foreground">{t('balance')}</p>
      <Skeleton className="mt-2 h-10 w-40 max-w-full" />
    </Card>
  );
}

function UsageSkeleton({ filters }: { filters: boolean }) {
  const t = useTranslations('analytics.core');
  return (
    <>
      {filters && (
        <Card className="overflow-hidden">
          <FilterSkeleton />
        </Card>
      )}
      <div
        className={
          filters ? undefined : 'grid gap-4 xl:grid-cols-[minmax(300px,1fr)_minmax(0,2.5fr)]'
        }
      >
        {!filters && <BalanceSkeleton />}
        <dl
          className={
            filters
              ? 'grid grid-cols-2 gap-5 rounded-2xl bg-card p-5 lg:grid-cols-4'
              : 'grid min-h-40 items-center gap-5 rounded-2xl bg-card p-5 sm:grid-cols-3'
          }
        >
          {['requests', 'tokens', 'charge'].map((label) => (
            <div key={label}>
              <dt className="text-xs text-muted-foreground">{t(label)}</dt>
              <dd className="mt-3">
                <Skeleton className="h-7 w-20 max-w-full" />
              </dd>
            </div>
          ))}
          {filters && (
            <div>
              <dt>
                <Skeleton className="h-4 w-20" />
              </dt>
              <dd className="mt-3">
                <Skeleton className="h-7 w-16" />
              </dd>
            </div>
          )}
        </dl>
      </div>
      {filters ? (
        <Skeleton className="h-11 w-64 max-w-full" />
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1.8fr)_minmax(300px,1fr)]">
          <Skeleton className="h-80 rounded-2xl" />
          <Skeleton className="h-80 rounded-2xl" />
        </div>
      )}
      <TableSkeleton
        columns={[
          'localTime',
          'model',
          'input',
          'output',
          'totalTokens',
          'charge',
          'duration',
          'requestId',
          'details',
        ].map((column) => t(column))}
      />
    </>
  );
}

export function ConsolePageSkeleton({
  pathname,
  session = false,
}: {
  pathname: string;
  session?: boolean;
}) {
  const t = useTranslations();
  const page = loadingPage(pathname);
  const labels: LoadingCopy = pageCopy[page];
  const title = t(labels.title);
  return (
    <section aria-label={title} aria-busy="true" className="min-w-0 space-y-6">
      <p role="status" className="sr-only">
        {t(session ? 'auth.loadingSession' : (labels.loading ?? 'analytics.core.loading'))}
      </p>
      <ConsolePageHeading title={title}>
        <Skeleton className="h-10 w-36 rounded-control" />
      </ConsolePageHeading>
      <ConsoleLoadingBody page={page} />
    </section>
  );
}

function PanelSkeleton() {
  return (
    <Card className="space-y-4 p-5 sm:p-6">
      <Skeleton className="h-6 w-48 max-w-full" />
      <Skeleton className="h-4 w-3/4" />
      <Skeleton className="h-4 w-1/2" />
    </Card>
  );
}

function ConsoleLoadingBody({ page }: { page: LoadingPage }) {
  const t = useTranslations();
  switch (page) {
    case 'dashboard':
    case 'usage':
      return <UsageSkeleton filters={page === 'usage'} />;
    case 'keys':
      return (
        <TableSkeleton
          toolbar
          columns={['credential', 'spend', 'models', 'created', 'expires', 'status', 'actions'].map(
            (column) => t(`console.keyPage.${column}`),
          )}
        />
      );
    case 'wallet':
    case 'order':
      return (
        <>
          <BalanceSkeleton />
          <PanelSkeleton />
        </>
      );
    case 'ledger':
      return (
        <TableSkeleton
          columns={[
            'id',
            'date',
            'event',
            'balanceDelta',
            'reservedDelta',
            'requestId',
            'reference',
          ].map((column) => t(`billing.live.${column}`))}
        />
      );
    case 'teams':
      return (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          <PanelSkeleton />
          <PanelSkeleton />
          <PanelSkeleton />
        </div>
      );
    default:
      return <PanelSkeleton />;
  }
}

interface LoadingCopy {
  title: string;
  loading?: string;
}

const pageCopy = {
  dashboard: { title: 'analytics.dashboard.title' },
  usage: { title: 'analytics.usage.title' },
  keys: { title: 'console.keyPage.title' },
  wallet: { title: 'billing.live.walletTitle' },
  ledger: { title: 'billing.live.ledgerTitle' },
  order: { title: 'payments.orderDetails' },
  teams: {
    title: 'teams.workspaces',
    loading: 'teams.loading',
  },
  support: { title: 'support.title' },
  supportManage: { title: 'support.manageTickets' },
  profile: { title: 'console.profile.title', loading: 'auth.loadingSession' },
  console: { title: 'console.console' },
} satisfies Record<string, LoadingCopy>;

type LoadingPage = keyof typeof pageCopy;

const exactPages: Record<string, LoadingPage | undefined> = {
  '/console': 'dashboard',
  '/console/usage': 'usage',
  '/console/keys': 'keys',
  '/console/billing': 'wallet',
  '/console/billing/ledger': 'ledger',
  '/console/teams': 'teams',
  '/console/profile': 'profile',
  '/console/support': 'support',
  '/console/support/manage': 'supportManage',
};

function loadingPage(pathname: string): LoadingPage {
  const path = pathname.replace(/\/$/, '');
  const exact = exactPages[path];
  if (exact) return exact;
  if (path.startsWith('/console/recharges/')) return 'order';
  if (path.startsWith('/console/support/manage/')) return 'supportManage';
  if (path.startsWith('/console/support/')) return 'support';
  return 'console';
}
