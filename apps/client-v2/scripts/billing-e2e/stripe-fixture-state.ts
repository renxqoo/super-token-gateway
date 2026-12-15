import type { ServerResponse } from 'node:http';

export interface StripeFixtureAccount {
  id: string;
  username: string;
}

export type StripeFixtureStatus = 'pending' | 'success' | 'failed' | 'expired';
export interface StripeFixtureOrder {
  id: number;
  user_id: number;
  amount: number;
  money: number;
  expected_pay_usd_cents: string;
  trade_no: string;
  payment_method: 'stripe';
  payment_provider: 'stripe';
  create_time: number;
  complete_time: number;
  status: StripeFixtureStatus;
  credited_credits: string | null;
  credit_status: 'none' | 'credited' | 'unknown';
}

export interface StripeFixtureSettings {
  enabled: boolean;
  min: number;
  quoteCents: number | null;
  wechatRate: number;
  quoteMode: 'normal' | 'hold';
  payMode: 'normal' | 'hold' | 'business-failure' | 'checkout-failure' | 'disconnect';
}

interface StripeFixtureState {
  settings: StripeFixtureSettings;
  metrics: { infoCount: number; quoteCount: number; payCount: number; listCount: number };
  wechatQuoteCount: number;
  payBodies: (Record<string, unknown> | null)[];
  orders: StripeFixtureOrder[];
  held: Record<'quote' | 'pay', Map<ServerResponse, () => void>>;
  nextId: number;
}

const accounts = new WeakMap<StripeFixtureAccount, StripeFixtureState>();

export function stripeFixtureState(account: StripeFixtureAccount): StripeFixtureState {
  let state = accounts.get(account);
  if (!state) {
    state = {
      settings: {
        enabled: true,
        min: 1,
        quoteCents: null,
        wechatRate: 78329,
        quoteMode: 'normal',
        payMode: 'normal',
      },
      metrics: { infoCount: 0, quoteCount: 0, payCount: 0, listCount: 0 },
      wechatQuoteCount: 0,
      payBodies: [],
      orders: [],
      held: { quote: new Map(), pay: new Map() },
      nextId: 1,
    };
    accounts.set(account, state);
  }
  return state;
}

export function stripeFixturePrice(account: StripeFixtureAccount, amount: number) {
  return stripeFixtureState(account).settings.quoteCents ?? amount * 100;
}

export function stripeFixtureCreditMicro(account: StripeFixtureAccount) {
  return stripeFixtureState(account).orders.reduce(
    (sum, order) =>
      sum +
      (order.credit_status === 'credited' && order.credited_credits
        ? BigInt(order.credited_credits.replace('.', ''))
        : 0n),
    0n,
  );
}

export function inspectStripeFixture(account: StripeFixtureAccount) {
  const state = stripeFixtureState(account);
  return {
    username: account.username,
    ownerId: account.id,
    settings: { ...state.settings },
    metrics: { ...state.metrics },
    wechatQuoteCount: state.wechatQuoteCount,
    payBodies: structuredClone(state.payBodies),
    orders: state.orders.map((order) => ({ ...order })),
    held: { quote: state.held.quote.size, pay: state.held.pay.size },
    creditedMicro: stripeFixtureCreditMicro(account).toString(),
  };
}

export function holdStripeFixtureResponse(
  account: StripeFixtureAccount,
  response: ServerResponse,
  { operation, send }: { operation: 'quote' | 'pay'; send: () => void },
) {
  const held = stripeFixtureState(account).held[operation];
  held.set(response, send);
  response.once('close', () => held.delete(response));
}

export function releaseStripeFixtureResponses(
  account: StripeFixtureAccount,
  operation: 'quote' | 'pay',
) {
  const state = stripeFixtureState(account);
  if (operation === 'quote') state.settings.quoteMode = 'normal';
  else state.settings.payMode = 'normal';
  for (const [response, send] of state.held[operation]) {
    state.held[operation].delete(response);
    if (!response.destroyed) send();
  }
}

export function disposeStripeFixtures(accountList: Iterable<StripeFixtureAccount>) {
  for (const account of accountList) {
    const state = accounts.get(account);
    if (!state) continue;
    for (const held of [state.held.quote, state.held.pay]) {
      for (const response of held.keys()) response.destroy();
      held.clear();
    }
    accounts.delete(account);
  }
}
