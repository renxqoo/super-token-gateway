import { expect, it } from 'vitest';
import { parsePaymentOrder } from '../payment-parser.server';
it('keeps net credited quota separate from gross principal and credit_pending state', () => {
  const order = parsePaymentOrder({
    id: '01234567-0123-0123-0123-012345678901',
    user_id: '8',
    currency: 'usd',
    amount_usd_cents: '100',
    amount_quota: '1000000',
    quota_per_usd: '1000000',
    credited_quota: '987654',
    credited_credits: '98.7654',
    credit_status: 'partial',
    fee_mode: 'deduct',
    state: 'credit_pending',
    invoice_id: null,
    checkout_url: null,
    latest_payment_status: null,
    created_at: '2026-11-04T00:00:00Z',
    updated_at: '2026-11-04T00:00:00Z',
    paid_at: null,
    archived: false,
    archived_at: null,
    pay_currency: 'usdttrc20',
    expires_at: '2026-11-04T00:15:00Z',
    payment_window_expired: false,
  });
  expect(order).toMatchObject({
    creditMicro: '987654',
    amountUsdCents: '100',
    state: 'credit_pending',
    creditStatus: 'partial',
    feeMode: 'deduct',
  });
});
