'use client';

import { Search } from 'lucide-react';
import { useLinkStatus } from 'next/link';
import { useState } from 'react';
import { Button } from '../../../components/ui/button';
import { ButtonLink } from '../../../components/ui/button-link';
import { useConsolePageMessages, ConsolePageHeading, CreditAmount } from '../index';
import { Card } from '../../../components/ui/card';
import { Icon } from '../../../components/ui/icon';
import { Input } from '../../../components/ui/input';
import { Select } from '../../../components/ui/select';
import { Table } from '../../../components/ui/table';
import { LocalTime } from '../../../components/ui/local-time';
import { RefreshButton } from '../../../components/ui/refresh-button';
import { Spinner } from '../../../components/ui/spinner';
import { toast } from '../../../components/ui/toast';
import { TablePagination } from '../../../components/data-table/table-pagination';
import { formatMicroCredits } from '../../../lib/credits';
import { useLocale, useTranslations } from '../../../lib/i18n';
import type { StripeOrder, StripeOrderPage } from './stripe-contract';
import { formatPaymentAmount } from './payment-values';
import { PaymentOrderStatus } from './payment-order-status';
import { useTopupOrdersQuery, type TopupOrdersInitial } from './order-query';
import {
  downloadOrderHistory,
  normalizeOrderState,
  totalOrderUsdCents,
} from './recharge-order-reconciliation';
import { StripeQueryError } from './stripe-ui-error';
import { isStripeOrderPayment } from './stripe-values';

type OrderStateFilter = 'all' | 'paid' | 'completed' | 'open' | 'expired' | 'failed';

const ORDER_STATES: readonly OrderStateFilter[] = [
  'all',
  'paid',
  'completed',
  'open',
  'expired',
  'failed',
];

function isOrderStateFilter(value: string): value is OrderStateFilter {
  return (ORDER_STATES as readonly string[]).includes(value);
}

export function RechargeOrdersPage({
  initial,
  display = 'page',
  refreshOnMount = false,
}: {
  initial?: TopupOrdersInitial;
  display?: 'page' | 'tab' | 'background';
  refreshOnMount?: boolean;
}) {
  const t = useTranslations('payments');
  const billing = useTranslations('billing');
  const billingLive = useTranslations('billing.live');
  const analytics = useTranslations('analytics.core');
  const backLabel = t('back');
  const [input, setInput] = useState(() => ({
    page: initial?.result.ok ? initial.result.data.page : 1,
    size: initial?.result.ok ? initial.result.data.size : 20,
  }));
  const [statusFilter, setStatusFilter] = useState<OrderStateFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const query = useTopupOrdersQuery(input, initial, refreshOnMount);
  if (display === 'background') return null;
  const { data: page, error, isFetching: pending } = query;
  const needle = searchQuery.trim().toLowerCase();
  const visibleOrders = page
    ? page.items.filter((order) => {
        if (statusFilter !== 'all' && normalizeOrderState(order) !== statusFilter) return false;
        if (!needle) return true;
        return (
          order.id.toLowerCase().includes(needle) || order.tradeNo.toLowerCase().includes(needle)
        );
      })
    : [];

  function exportOrders() {
    if (!page || visibleOrders.length === 0) return;
    try {
      downloadOrderHistory(visibleOrders);
      toast.add({ title: analytics('exportSuccess'), type: 'success' });
    } catch {
      toast.add({ title: billing('downloadError'), type: 'error' });
    }
  }

  return (
    <section className="space-y-5" aria-label={t('orders')} aria-busy={pending}>
      {display === 'tab' ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-[17px] font-bold tracking-tight text-foreground">{t('orders')}</h2>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              disabled={!page || visibleOrders.length === 0}
              onClick={exportOrders}
              className="ambient-card h-9 rounded-full border-0 bg-card px-4 text-xs font-semibold text-foreground hover:bg-surface-low"
            >
              <Icon name="download" />
              {billingLive('exportOrders')}
            </Button>
            <RefreshButton
              variant="outline"
              pending={pending}
              onClick={() => void query.refresh()}
              className="ambient-card h-9 rounded-full border-0 bg-card px-3.5 text-xs font-medium text-on-surface-variant hover:bg-surface-low hover:text-foreground"
            >
              {t('refresh')}
            </RefreshButton>
          </div>
        </div>
      ) : (
        <ConsolePageHeading title={t('orders')}>
          <Button
            variant="outline"
            disabled={!page || visibleOrders.length === 0}
            onClick={exportOrders}
            className="ambient-card h-9 rounded-full border-0 bg-card px-4 text-xs font-semibold text-foreground hover:bg-surface-low"
          >
            <Icon name="download" />
            {billingLive('exportOrders')}
          </Button>
          <ButtonLink
            href="/console/billing"
            variant="outline"
            className="ambient-card relative h-9 rounded-full border-0 bg-card px-4 text-xs font-medium text-foreground hover:bg-surface-low"
            aria-label={backLabel}
          >
            {backLabel}
            <WalletNavigationStatus />
          </ButtonLink>
          <RefreshButton
            variant="outline"
            pending={pending}
            onClick={() => void query.refresh()}
            className="ambient-card h-9 rounded-full border-0 bg-card px-3.5 text-xs font-medium text-on-surface-variant hover:bg-surface-low hover:text-foreground"
          >
            {t('refresh')}
          </RefreshButton>
        </ConsolePageHeading>
      )}
      {error && <StripeQueryError error={error} />}
      {!page && !error && pending && (
        <div className="flex justify-center p-8">
          <Spinner aria-label={billingLive('loading')} />
        </div>
      )}
      {page && (
        <>
          <RechargeOrderSummaryBar
            orders={visibleOrders}
            statusFilter={statusFilter}
            searchQuery={searchQuery}
            onStatusChange={setStatusFilter}
            onSearchChange={setSearchQuery}
          />
          <RechargeOrderTable
            page={page}
            items={visibleOrders}
            filtered={Boolean(needle) || statusFilter !== 'all'}
            pending={pending}
            onPageChange={(next) => setInput({ page: next, size: page.size })}
          />
        </>
      )}
      <p className="text-xs leading-5 text-muted-foreground">
        {t('orderNotice')}{' '}
        {visibleOrders.some((order) =>
          isStripeOrderPayment(order.paymentProvider, order.paymentMethod),
        ) && t('previewPromotion')}
      </p>
    </section>
  );
}

function RechargeOrderSummaryBar({
  orders,
  statusFilter,
  searchQuery,
  onStatusChange,
  onSearchChange,
}: {
  orders: readonly StripeOrder[];
  statusFilter: OrderStateFilter;
  searchQuery: string;
  onStatusChange: (next: OrderStateFilter) => void;
  onSearchChange: (next: string) => void;
}) {
  const t = useTranslations('payments');
  const billing = useTranslations('billing');
  const billingLive = useTranslations('billing.live');
  const locale = useLocale();
  const copy = useConsolePageMessages().billing;
  const totalUsdCents = totalOrderUsdCents(orders);
  const totalCreditedMicro = orders
    .reduce(
      (sum, order) =>
        order.status === 'success' && order.creditMicro !== null
          ? sum + BigInt(order.creditMicro)
          : sum,
      0n,
    )
    .toString();
  return (
    <div className="ambient-card flex flex-col gap-3 rounded-[20px] bg-card p-4 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:px-5">
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="relative">
          <Search
            className="pointer-events-none absolute inset-y-0 start-3 my-auto size-3.5 text-outline"
            aria-hidden="true"
          />
          <Input
            type="search"
            aria-label={copy.searchOrderId}
            placeholder={copy.searchOrderId}
            value={searchQuery}
            onChange={(event) => onSearchChange(event.target.value)}
            className="h-9 w-44 rounded-full border-0 bg-surface-low ps-8 pe-3 text-xs text-foreground placeholder:text-outline focus-visible:ring-2 focus-visible:ring-brand-secondary/20 [&::-webkit-search-cancel-button]:hidden"
          />
        </div>
        <Select
          label={billing('filterStatus')}
          value={statusFilter}
          onValueChange={(value) => {
            if (isOrderStateFilter(value)) onStatusChange(value);
          }}
          options={[
            { value: 'all', label: billing('statuses.all') },
            { value: 'paid', label: t('states.paid') },
            { value: 'completed', label: t('statuses.finished') },
            { value: 'open', label: t('states.open') },
            { value: 'expired', label: t('states.expired') },
            { value: 'failed', label: t('states.failed') },
          ]}
          className="h-9 min-h-9 min-w-36 rounded-full border-0 bg-surface-low px-3.5 text-xs font-medium text-foreground"
        />
        <p className="font-mono-tabular text-xs font-medium text-on-surface-variant">
          {billingLive('ordersSummary', {
            count: new Intl.NumberFormat(locale).format(orders.length),
          })}
        </p>
      </div>
      <dl className="font-mono-tabular flex flex-wrap items-center gap-x-5 gap-y-2 text-xs">
        <div className="flex items-baseline gap-1.5">
          <dt className="font-sans text-on-surface-variant">{t('amount')}</dt>
          <dd className="font-semibold text-foreground">
            <bdi>
              {totalUsdCents === null ? '-' : formatPaymentAmount(totalUsdCents, locale, 'usd')}
            </bdi>
          </dd>
        </div>
        <div className="flex items-baseline gap-1.5">
          <dt className="font-sans text-on-surface-variant">{t('credits')}</dt>
          <dd className="font-semibold text-foreground">
            <CreditAmount micro={totalCreditedMicro} />
          </dd>
        </div>
      </dl>
    </div>
  );
}

function WalletNavigationStatus() {
  const { pending } = useLinkStatus();
  const t = useTranslations('billing.live');
  return pending ? (
    <Spinner aria-label={t('loading')} className="absolute end-1 motion-reduce:animate-none" />
  ) : null;
}

function RechargeOrderTable({
  page,
  items,
  filtered,
  pending,
  onPageChange,
}: {
  page: StripeOrderPage;
  items: StripeOrder[];
  filtered: boolean;
  pending: boolean;
  onPageChange: (page: number) => void;
}) {
  const t = useTranslations('payments');
  const analytics = useTranslations('analytics.core');
  const locale = useLocale();
  return (
    <Card className="ambient-card overflow-hidden rounded-[24px] border-0 p-6">
      <Table className="[&_th]:!px-2 [&_th]:py-2.5 [&_thead_th]:bg-transparent [&_thead_th]:font-sans [&_thead_th]:text-[11.5px] [&_thead_th]:font-medium [&_thead_th]:tracking-normal [&_thead_th]:text-outline [&_thead_th]:normal-case [&_td]:!px-2 [&_td]:py-3">
        <caption className="sr-only">{t('orders')}</caption>
        <thead>
          <tr className="border-b border-surface-container">
            {['id', 'method', 'amount', 'credits', 'state', 'created', 'paidAt'].map((field) => (
              <th key={field} scope="col" className="text-start">
                {t(field)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-surface-container">
          {items.length === 0 && (
            <tr>
              <td className="h-32 text-center text-muted-foreground" colSpan={7}>
                {filtered ? analytics('empty') : t('empty')}
              </td>
            </tr>
          )}
          {items.map((order) => {
            const amount =
              order.amountUsdCents === null
                ? '-'
                : formatPaymentAmount(order.amountUsdCents, locale, 'usd');
            let credit;
            if (order.creditMicro === null) {
              credit = <span className="text-outline">{'-'}</span>;
            } else if (order.status === 'success') {
              credit = (
                <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                  <CreditAmount micro={order.creditMicro} />
                </span>
              );
            } else {
              const credits = formatMicroCredits(order.creditMicro, locale, {
                fractionDigits: 4,
              });
              credit = (
                <bdi className="text-on-surface-variant">
                  {order.amountUsdCents === null
                    ? t('previewCredits', { credits })
                    : t('estimate', { amount, credits })}
                </bdi>
              );
            }
            const state = normalizeOrderState(order);
            return (
              <tr key={order.id} className="transition-colors hover:bg-surface/60">
                <td className="font-mono-tabular max-w-[168px] text-[12px]">
                  <bdi className="font-semibold text-foreground">{order.id}</bdi>
                  <p
                    title={order.tradeNo}
                    className="mt-0.5 truncate text-[11px] text-on-surface-variant"
                  >
                    <bdi>{order.tradeNo}</bdi>
                  </p>
                </td>
                <td className="text-[12px] text-foreground">
                  <bdi className="font-medium capitalize">{order.paymentProvider}</bdi>
                  <p className="text-[11px] text-on-surface-variant">
                    <bdi>{order.paymentMethod}</bdi>
                  </p>
                </td>
                <td className="font-mono-tabular text-[12px] font-medium text-foreground">
                  <bdi>{amount}</bdi>
                </td>
                <td className="font-mono-tabular text-[12px]">{credit}</td>
                <td>
                  {state === 'completed' ? (
                    <span className="inline-flex items-center rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11.5px] font-semibold whitespace-nowrap text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">
                      {t('statuses.finished')}
                    </span>
                  ) : (
                    <PaymentOrderStatus state={state} />
                  )}
                </td>
                <td className="font-mono-tabular text-[11.5px] text-on-surface-variant">
                  <LocalTime timestamp={order.createdAt} />
                </td>
                <td className="font-mono-tabular text-[11.5px] text-on-surface-variant">
                  {order.completedAt ? <LocalTime timestamp={order.completedAt} /> : '-'}
                </td>
              </tr>
            );
          })}
        </tbody>
      </Table>
      <TablePagination
        page={page.page}
        size={page.size}
        total={String(page.total)}
        maxPage={1000000}
        disabled={pending}
        onPageChange={onPageChange}
      />
    </Card>
  );
}
