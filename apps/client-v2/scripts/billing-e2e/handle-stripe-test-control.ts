import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AuthTestState } from '../auth-e2e/auth-test-types';
import { readAuthTestJson } from '../auth-e2e/read-auth-test-json';
import {
  inspectStripeFixture,
  releaseStripeFixtureResponses,
  stripeFixtureState,
  type StripeFixtureSettings,
} from './stripe-fixture-state';

export async function handleStripeTestControl(
  request: IncomingMessage,
  response: ServerResponse,
  auth: AuthTestState,
) {
  const input = await readAuthTestJson(request);
  const account = typeof input?.username === 'string' ? auth.accounts.get(input.username) : null;
  response.setHeader('Content-Type', 'application/json');
  response.setHeader('Cache-Control', 'no-store');
  if (
    !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(request.socket.remoteAddress ?? '') ||
    !account ||
    input?.password !== account.password
  ) {
    response.writeHead(403).end('{}');
    return;
  }
  if (!validControl(input)) {
    response.writeHead(400).end('{}');
    return;
  }
  const state = stripeFixtureState(account);
  if (input.action === 'configure') Object.assign(state.settings, input.settings);
  else if (input.action === 'release') releaseStripeFixtureResponses(account, input.operation);
  else if (input.action === 'status') {
    const status = updateOrderStatus(state.orders, input);
    if (status !== 200) {
      response.writeHead(status).end('{}');
      return;
    }
  }
  response.end(JSON.stringify(inspectStripeFixture(account)));
}

function updateOrderStatus(
  orders: ReturnType<typeof stripeFixtureState>['orders'],
  input: Extract<Control, { action: 'status' }>,
) {
  const order = orders.find((item) => item.id === input.orderId);
  if (!order) return 404;
  if (order.status !== 'pending' && order.status !== input.status) return 409;
  order.status = input.status;
  order.credit_status = input.status === 'success' ? 'credited' : 'none';
  order.credited_credits = input.status === 'success' ? `${order.amount * 100}.0000` : '0.0000';
  order.complete_time ||= Math.floor(Date.now() / 1000);
  return 200;
}

type Control =
  | { action: 'inspect' }
  | { action: 'configure'; settings: Partial<StripeFixtureSettings> }
  | { action: 'release'; operation: 'quote' | 'pay' }
  | { action: 'status'; orderId: number; status: 'success' | 'failed' | 'expired' };

function validControl(input: Record<string, unknown>): input is Record<string, unknown> & Control {
  const keys = Object.keys(input).filter((key) => key !== 'username' && key !== 'password');
  if (input.action === 'inspect') return keys.length === 1;
  if (input.action === 'configure') return keys.length === 2 && validSettings(input.settings);
  if (input.action === 'release')
    return keys.length === 2 && (input.operation === 'quote' || input.operation === 'pay');
  return (
    input.action === 'status' &&
    keys.length === 3 &&
    typeof input.orderId === 'number' &&
    Number.isSafeInteger(input.orderId) &&
    input.orderId > 0 &&
    (input.status === 'success' || input.status === 'failed' || input.status === 'expired')
  );
}

function validSettings(value: unknown): value is Partial<StripeFixtureSettings> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const settings = Object.entries(value);
  return settings.length > 0 && settings.every(([key, item]) => validSetting(key, item));
}

function validSetting(key: string, item: unknown) {
  if (key === 'enabled') return typeof item === 'boolean';
  if (key === 'min') return integerInRange(item, 10000);
  if (key === 'quoteCents') return item === null || integerInRange(item, 100000000);
  if (key === 'wechatRate') return integerInRange(item, 1000000);
  if (key === 'quoteMode') return item === 'normal' || item === 'hold';
  if (key === 'payMode')
    return ['normal', 'hold', 'business-failure', 'checkout-failure', 'disconnect'].includes(
      String(item),
    );
  return false;
}

function integerInRange(value: unknown, max: number) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= max;
}
