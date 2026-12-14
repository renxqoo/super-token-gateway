import type { IncomingMessage, ServerResponse } from 'node:http';
import { readAuthTestJson } from '../auth-e2e/read-auth-test-json';
import { respondGatewayTest, respondAuthTest } from '../auth-e2e/respond-auth-test';
import {
  holdStripeFixtureResponse,
  stripeFixturePrice,
  stripeFixtureState,
  type StripeFixtureAccount,
} from './stripe-fixture-state';

export async function dispatchStripeUpstream(
  request: IncomingMessage,
  response: ServerResponse,
  account: StripeFixtureAccount,
) {
  const url = new URL(request.url ?? '/', 'https://localhost');
  const path = url.pathname;
  if (
    ![
      '/api/user/topup/info',
      '/api/user/topup/self',
      '/oneaster/v1/billing/preview',
      '/oneaster/v1/billing/stripe/wechat/preview',
      '/api/user/stripe/pay',
      '/api/user/stripe/wechat/pay',
    ].includes(path)
  )
    return false;
  const state = stripeFixtureState(account);
  if (path === '/oneaster/v1/billing/preview') {
    preview(response, account, { url, method: request.method });
  } else if (path === '/oneaster/v1/billing/stripe/wechat/preview') {
    wechatPreview(response, account, { url, method: request.method });
  } else if (path === '/api/user/topup/info' && request.method === 'GET') {
    state.metrics.infoCount += 1;
    respondAuthTest(response, {
      enable_stripe_topup: state.settings.enabled,
      stripe_min_topup: state.settings.min,
    });
  } else if (path === '/api/user/topup/self' && request.method === 'GET') {
    listOrders(response, account, url);
  } else if (
    request.method === 'POST' &&
    (path === '/api/user/stripe/pay' || path === '/api/user/stripe/wechat/pay')
  ) {
    await purchase(request, response, { account, wechat: path === '/api/user/stripe/wechat/pay' });
  } else respondAuthTest(response, null, 405);
  return true;
}

function listOrders(response: ServerResponse, account: StripeFixtureAccount, url: URL) {
  const state = stripeFixtureState(account);
  state.metrics.listCount += 1;
  const page = integerQuery(url.searchParams.get('p'), 1000000);
  const size = integerQuery(url.searchParams.get('page_size'), 100);
  const keyword = url.searchParams.get('keyword');
  const orders = keyword
    ? state.orders.filter((order) => order.trade_no.includes(keyword))
    : state.orders;
  if (page === null || size === null) respondAuthTest(response, null, 400);
  else
    respondAuthTest(response, {
      page,
      page_size: size,
      total: orders.length,
      items: orders.toReversed().slice((page - 1) * size, page * size),
    });
}

function integerQuery(value: string | null, max: number) {
  if (value === null || !/^[1-9]\d*$/.test(value)) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number <= max ? number : null;
}

async function purchase(
  request: IncomingMessage,
  response: ServerResponse,
  { account, wechat }: { account: StripeFixtureAccount; wechat: boolean },
) {
  const state = stripeFixtureState(account);
  state.metrics.payCount += 1;
  const body = await readAuthTestJson(request);
  state.payBodies.push(body);
  if (typeof request.headers.origin !== 'string' || !request.headers.origin) {
    respondAuthTest(response, null, 403);
    return;
  }
  if (body && hasUnsupportedCheckoutFields(body, wechat)) {
    paymentReply(
      response,
      {
        error: { code: 'invalid_checkout_request', message: 'Unsupported hosted checkout request' },
      },
      400,
    );
    return;
  }
  if (!validPurchase(body) || !Number.isSafeInteger(Number(account.id)) || Number(account.id) < 1) {
    paymentReply(response, { message: 'error', data: null }, 400);
    return;
  }
  if (
    !state.settings.enabled ||
    body.amount < state.settings.min ||
    state.settings.payMode === 'business-failure'
  ) {
    paymentReply(response, { message: 'error', data: null });
    return;
  }
  const cents = stripeFixturePrice(account, body.amount);
  const checkout = wechat ? wechatFields(cents, state.settings.wechatRate) : undefined;
  if (
    checkout &&
    !matchesWeChatAmount(body.expected_checkout_amount_minor, checkout.checkout_amount_minor)
  ) {
    paymentReply(
      response,
      { error: { code: 'preview_changed', message: 'Payment quote changed' } },
      409,
    );
    return;
  }
  createOrder(response, account, { amount: body.amount, cents, checkout });
}

function hasUnsupportedCheckoutFields(body: Record<string, unknown>, wechat: boolean) {
  return (
    'checkout_method' in body ||
    'return_url' in body ||
    (!wechat && 'expected_checkout_amount_minor' in body)
  );
}

function matchesWeChatAmount(expected: unknown, actual: string) {
  return expected === undefined || expected === actual;
}

function wechatPreview(
  response: ServerResponse,
  account: StripeFixtureAccount,
  { url, method }: { url: URL; method?: string },
) {
  const cents = url.searchParams.get('amount_usd_cents');
  if (method !== 'GET' || url.searchParams.size !== 1 || !cents || !/^[1-9]\d{0,7}$/.test(cents)) {
    respondGatewayTest(response, null, 400);
    return;
  }
  const state = stripeFixtureState(account);
  state.wechatQuoteCount++;
  const amount = Number(cents) / 100;
  if (!state.settings.enabled) {
    respondGatewayTest(response, null, 503);
    return;
  }
  if (!Number.isInteger(amount) || amount < state.settings.min || amount > 10000) {
    invalidAmount(response, { cents, minimum: state.settings.min });
    return;
  }
  const usdCents = stripeFixturePrice(account, amount);
  const checkout = wechatFields(usdCents, state.settings.wechatRate);
  if (String(usdCents) !== cents) {
    respondGatewayTest(response, null, 409);
    return;
  }
  respondGatewayTest(response, {
    ...checkoutPreview(amount, usdCents),
    ...checkout,
    checkout_request: {
      amount,
      payment_method: 'stripe',
      expected_checkout_amount_minor: checkout.checkout_amount_minor,
    },
  });
}

function preview(
  response: ServerResponse,
  account: StripeFixtureAccount,
  { url, method }: { url: URL; method?: string },
) {
  const cents = url.searchParams.get('amount_usd_cents');
  const provider = url.searchParams.get('provider');
  if (
    method !== 'GET' ||
    !cents ||
    !/^[1-9]\d{0,7}$/.test(cents) ||
    !['stripe', 'nowpayments'].includes(provider ?? '') ||
    !validPreviewQuery(url)
  ) {
    respondGatewayTest(response, null, 400);
    return;
  }
  const common = previewFields(cents, provider);
  if (provider === 'nowpayments') {
    const payCurrency = url.searchParams.get('pay_currency') ?? 'usdttrc20';
    if (BigInt(cents) < 1500n || BigInt(cents) > 1000000n) {
      invalidAmount(response);
      return;
    }
    respondGatewayTest(response, {
      ...common,
      credit_basis: 'net_settlement',
      fee_mode: 'deduct',
      checkout_request: { amount_usd_cents: cents, pay_currency: payCurrency, fee_mode: 'deduct' },
    });
    return;
  }
  stripePreview(response, account, { cents, common });
}

function stripePreview(
  response: ServerResponse,
  account: StripeFixtureAccount,
  {
    cents,
    common,
  }: {
    cents: string;
    common: ReturnType<typeof previewFields>;
  },
) {
  const state = stripeFixtureState(account);
  state.metrics.quoteCount++;
  const amount = Number(cents) / 100;
  if (!state.settings.enabled) {
    respondGatewayTest(response, null, 503);
    return;
  }
  if (!Number.isInteger(amount) || amount < state.settings.min || amount > 10000) {
    invalidAmount(response, { cents, minimum: state.settings.min });
    return;
  }
  const chargedCents = stripeFixturePrice(account, amount);
  const send = () => {
    if (chargedCents !== Number(cents)) {
      respondGatewayTest(response, null, 409);
      return;
    }
    respondGatewayTest(response, {
      ...common,
      credit_basis: 'purchased_quota',
      fee_mode: null,
      checkout_request: { amount, payment_method: 'stripe' },
    });
  };
  if (state.settings.quoteMode === 'hold')
    holdStripeFixtureResponse(account, response, { operation: 'quote', send });
  else send();
}

function createOrder(
  response: ServerResponse,
  account: StripeFixtureAccount,
  {
    amount,
    cents,
    checkout,
  }: { amount: number; cents: number; checkout?: ReturnType<typeof wechatFields> },
) {
  const state = stripeFixtureState(account);
  const id = state.nextId++;
  const tradeNo = `stripe_fixture_${account.id}_${id}`;
  state.orders.push({
    id,
    user_id: Number(account.id),
    amount,
    money: amount,
    expected_pay_usd_cents: String(cents),
    trade_no: tradeNo,
    payment_method: 'stripe',
    payment_provider: 'stripe',
    create_time: Math.floor(Date.now() / 1000),
    complete_time: 0,
    status: 'pending',
    credited_credits: '0.0000',
    credit_status: 'none',
  });
  if (state.settings.payMode === 'checkout-failure') {
    paymentReply(response, {
      message: 'error',
      data: 'Failed to start payment',
      message_key: 'Failed to start payment',
    });
    return;
  }
  const send = () =>
    paymentReply(response, {
      message: 'success',
      data: {
        trade_no: tradeNo,
        preview: { ...checkoutPreview(amount, cents), ...checkout },
        pay_link: `https://checkout.stripe.com/g/pay/cs_test_fixture_${account.id}_${id}?locale=en#fixture-fragment`,
      },
    });
  if (state.settings.payMode === 'disconnect') response.destroy();
  else if (state.settings.payMode === 'hold')
    holdStripeFixtureResponse(account, response, { operation: 'pay', send });
  else send();
}

function checkoutPreview(amount: number, cents: number) {
  return {
    amount,
    amount_unit: 'quota_usd',
    currency: 'USD',
    original_pay_usd_cents: String(cents),
    pay_usd_cents: String(cents),
    discount_usd_cents: '0',
    discount_ratio: '1.0000',
    expected_credits: `${amount * 100}.0000`,
    credits_per_usd: 100,
    promotion_codes_enabled: false,
    discount_reason: 'no_discount',
    final_payment_amount_at_checkout: true,
  };
}

function wechatFields(cents: number, rate: number) {
  return {
    checkout_currency: 'HKD',
    checkout_amount_minor: String(Math.ceil((cents * rate) / 10000)),
    checkout_exchange_rate: (rate / 10000).toFixed(4),
    checkout_exchange_rate_date: '2026-12-03',
  };
}

function validPurchase(
  body: Record<string, unknown> | null,
): body is Record<string, unknown> & { amount: number } {
  return (
    body !== null &&
    Object.keys(body).every((key) =>
      [
        'amount',
        'payment_method',
        'expected_checkout_amount_minor',
        'success_url',
        'cancel_url',
      ].includes(key),
    ) &&
    typeof body.amount === 'number' &&
    Number.isSafeInteger(body.amount) &&
    body.amount >= 1 &&
    body.amount <= 10000 &&
    body.payment_method === 'stripe' &&
    (body.success_url == null ||
      body.success_url === 'https://api.oneaster.ai/billing/return/success') &&
    (body.cancel_url == null || body.cancel_url === 'https://api.oneaster.ai/billing/return/cancel')
  );
}

function paymentReply(
  response: ServerResponse,
  body:
    | { message: 'success' | 'error'; data: unknown; message_key?: string }
    | { error: { code: string; message: string } },
  status = 200,
) {
  response
    .writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    .end(JSON.stringify(body));
}

function invalidAmount(response: ServerResponse, stripe?: { cents: string; minimum: number }) {
  response.writeHead(400, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(
    JSON.stringify({
      error: {
        code: 'invalid_amount',
        message: 'Amount is outside configured payment limits',
        ...(stripe && {
          currency: 'USD',
          provider: 'stripe',
          amount_usd_cents: stripe.cents,
          min_amount_usd_cents: String(stripe.minimum * 100),
          max_amount_usd_cents: '1000000',
          step_usd_cents: '100',
        }),
      },
    }),
  );
}

function validPreviewQuery(url: URL) {
  return [...url.searchParams.keys()].every((key) =>
    ['provider', 'amount_usd_cents', 'pay_currency'].includes(key),
  );
}

function previewFields(cents: string, provider: string | null) {
  return {
    provider,
    currency: 'USD',
    amount_usd_cents: cents,
    original_pay_usd_cents: cents,
    pay_usd_cents: cents,
    discount_usd_cents: '0',
    discount_ratio: '1.0000',
    expected_credits: `${cents}.0000`,
    credits_per_usd: 100,
    fee_usd_cents: null,
    estimated_net_credits: null,
    promotion_codes_enabled: false,
    discount_reason: 'no_discount',
    final_payment_amount_at_checkout: true,
  };
}
