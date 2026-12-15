import { formatMicroCreditsPlain } from '../../../lib/credits';
import { buildExportFilename, buildReconciliationCsv, downloadCsvFile } from '../index';
import type { StripeOrder } from './stripe-contract';

export function normalizeOrderState({ status, creditMicro }: StripeOrder) {
  if (status === 'success') return creditMicro === null ? 'completed' : 'paid';
  if (status === 'pending') return 'open';
  return status;
}

function toUtcIso(timestamp: string | null): string {
  if (!timestamp) return '';
  const parsed = Date.parse(timestamp);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : timestamp;
}

function resolveDateBounds(orders: readonly StripeOrder[]): { from: string; to: string } {
  let minTime = Infinity;
  let maxTime = -Infinity;
  let from = '';
  let to = '';
  for (const order of orders) {
    const parsed = Date.parse(order.createdAt);
    if (!Number.isFinite(parsed)) continue;
    if (parsed < minTime) {
      minTime = parsed;
      from = order.createdAt;
    }
    if (parsed > maxTime) {
      maxTime = parsed;
      to = order.createdAt;
    }
  }
  const fallback = new Date().toISOString();
  return { from: from || fallback, to: to || fallback };
}

function formatUsdCentsPlain(cents: string | null): string {
  if (cents === null) return '';
  const value = BigInt(cents);
  const sign = value < 0n ? '-' : '';
  const magnitude = value < 0n ? -value : value;
  return `${sign}${(magnitude / 100n).toString()}.${(magnitude % 100n).toString().padStart(2, '0')}`;
}

function buildOrdersCsv(orders: readonly StripeOrder[]): string {
  return buildReconciliationCsv(
    [
      'order_id',
      'trade_no',
      'provider',
      'method',
      'amount_usd',
      'credited_credits',
      'credited_micro',
      'status',
      'created_at_utc',
      'paid_at_utc',
    ],
    orders.map((order) => [
      order.id,
      order.tradeNo,
      order.paymentProvider,
      order.paymentMethod,
      formatUsdCentsPlain(order.amountUsdCents),
      order.creditMicro !== null ? formatMicroCreditsPlain(order.creditMicro) : '',
      order.creditMicro ?? '',
      normalizeOrderState(order),
      toUtcIso(order.createdAt),
      toUtcIso(order.completedAt),
    ]),
  );
}

export function downloadOrderHistory(orders: readonly StripeOrder[]) {
  const { from, to } = resolveDateBounds(orders);
  const filename = buildExportFilename({
    scope: 'personal',
    report: 'recharge-orders',
    from,
    to,
    timeZone: 'utc',
  });
  downloadCsvFile(buildOrdersCsv(orders), filename);
}

export function totalOrderUsdCents(orders: readonly StripeOrder[]) {
  let total = 0n;
  for (const order of orders) {
    if (order.amountUsdCents === null) return null;
    total += BigInt(order.amountUsdCents);
  }
  return total.toString();
}
