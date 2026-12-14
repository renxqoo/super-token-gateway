import type { IncomingMessage, ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import { readAuthTestJson } from '../auth-e2e/read-auth-test-json';
import { respondGatewayTest as respondAuthTest } from '../auth-e2e/respond-auth-test';

interface TestOrder {
  id: string;
  user_id: string;
  currency: 'usd';
  amount_usd_cents: string;
  amount_quota: string;
  quota_per_usd: string;
  credited_quota: string;
  credited_credits: string;
  credit_status: string;
  fee_mode: string;
  payment_id: string | null;
  state: 'open';
  invoice_id: string;
  checkout_url: string;
  latest_payment_status: null;
  created_at: string;
  updated_at: string;
  paid_at: null;
  archived: boolean;
  archived_at: null;
  pay_currency: string;
  expires_at: string;
  payment_window_expired: boolean;
}
const accounts = new Map<string, Map<string, TestOrder>>();
function ordersFor(username: string) {
  let orders = accounts.get(username);
  if (!orders) {
    orders = new Map();
    accounts.set(username, orders);
  }
  return orders;
}

export async function dispatchPaymentsUpstream(
  request: IncomingMessage,
  response: ServerResponse,
  account: { id: string; username: string },
) {
  const url = new URL(request.url ?? '/', 'https://localhost');
  const base = '/oneaster/v1/billing/nowpayments';
  if (!url.pathname.startsWith(base)) return false;
  const orders = ordersFor(account.username);
  if (url.pathname === `${base}/capabilities` && request.method === 'GET') {
    respondAuthTest(response, capabilities(orders.size));
    return true;
  }
  if (url.pathname === `${base}/orders` && request.method === 'POST')
    await create(request, response, { account, orders });
  else if (url.pathname === `${base}/orders` && request.method === 'GET') {
    const page = Number(url.searchParams.get('page') ?? 1);
    const size = Number(url.searchParams.get('size') ?? 20);
    const items = [...orders.values()]
      .toReversed()
      .filter(
        (order) => !url.searchParams.has('state') || order.state === url.searchParams.get('state'),
      );
    respondAuthTest(response, {
      page,
      size,
      total: String(items.length),
      items: items.slice((page - 1) * size, page * size),
    });
  } else if (request.method === 'GET') {
    const order = [...orders.values()].find((item) => url.pathname === `${base}/orders/${item.id}`);
    respondAuthTest(response, order ?? null, order ? 200 : 404);
  } else respondAuthTest(response, null, 404);
  return true;
}

function capabilities(count: number) {
  return {
    enabled: true,
    currency: 'usd',
    min_amount_usd_cents: '1500',
    max_amount_usd_cents: '1000000',
    max_pending_orders: 50,
    pending_order_count: String(count),
    payment_options: [
      'usdttrc20',
      'usdtbsc',
      'usdterc20',
      'usdtmatic',
      'usdcsol',
      'usdcbsc',
      'usdc',
      'usdcmatic',
    ],
    default_pay_currency: 'usdttrc20',
    payment_window_seconds: 900,
    archive_enabled: false,
    cancellation_enabled: false,
  };
}

async function create(
  request: IncomingMessage,
  response: ServerResponse,
  { account, orders }: { account: { id: string }; orders: Map<string, TestOrder> },
) {
  const body = await readAuthTestJson(request);
  const key = request.headers['idempotency-key'];
  if (typeof key !== 'string' || !validBody(body)) {
    respondAuthTest(response, null, 400);
    return;
  }
  const previous = orders.get(key);
  if (previous) {
    if (
      previous.amount_usd_cents !== body.amount_usd_cents ||
      previous.pay_currency !== body.pay_currency
    )
      respondAuthTest(response, null, 409);
    else respondAuthTest(response, { reused: true, order: previous });
    return;
  }
  const invoice = String(9007199254740993n + BigInt(orders.size));
  const timestamp = new Date().toISOString();
  const order = makeOrder(account.id, body, { invoice, timestamp });
  orders.set(key, order);
  respondAuthTest(response, { reused: false, order }, 201);
}

function makeOrder(
  userId: string,
  body: { amount_usd_cents: string; pay_currency: string; fee_mode?: unknown },
  { invoice, timestamp }: { invoice: string; timestamp: string },
): TestOrder {
  return {
    id: randomUUID(),
    user_id: userId,
    currency: 'usd',
    amount_usd_cents: body.amount_usd_cents,
    amount_quota: (BigInt(body.amount_usd_cents) * 10000n).toString(),
    quota_per_usd: '1000000',
    credited_quota: '0',
    credited_credits: '0.0000',
    credit_status: 'none',
    fee_mode: body.fee_mode === 'on_top' ? 'on_top' : 'deduct',
    payment_id: null,
    state: 'open',
    invoice_id: invoice,
    checkout_url: `https://nowpayments.io/payment/?iid=${invoice}`,
    latest_payment_status: null,
    created_at: timestamp,
    updated_at: timestamp,
    paid_at: null,
    archived: false,
    archived_at: null,
    pay_currency: body.pay_currency,
    expires_at: new Date(Date.now() + 900000).toISOString(),
    payment_window_expired: false,
  };
}

function validBody(
  body: Record<string, unknown> | null,
): body is Record<string, unknown> & { pay_currency: string; amount_usd_cents: string } {
  return (
    body !== null &&
    (Object.keys(body).length === 2 ||
      (Object.keys(body).length === 3 && ['deduct', 'on_top'].includes(String(body.fee_mode)))) &&
    typeof body.pay_currency === 'string' &&
    [
      'usdttrc20',
      'usdtbsc',
      'usdterc20',
      'usdtmatic',
      'usdcsol',
      'usdcbsc',
      'usdc',
      'usdcmatic',
    ].includes(body.pay_currency) &&
    typeof body.amount_usd_cents === 'string' &&
    /^[1-9]\d*$/.test(body.amount_usd_cents) &&
    BigInt(body.amount_usd_cents) >= 1500n &&
    BigInt(body.amount_usd_cents) <= 1000000n
  );
}
