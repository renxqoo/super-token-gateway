import 'server-only';
import type { AuthResult } from '../../auth';
import type { ConsoleOwner, ConsoleRequest } from '../service/server';
import { runConsoleQuery } from '../service/server';
import type { ConsoleQueryInitial } from '../account/query';
import type { PaymentOrder } from './payment-contract';
import type { StripeOrderPage, StripeOrderQuery } from './stripe-contract';
import { createPaymentService } from './create-payment-service.server';
import { createStripeService } from './create-stripe-service.server';

export async function paymentOrderRead(
  request: ConsoleRequest,
  owner: ConsoleOwner,
  id: string,
): Promise<AuthResult<PaymentOrder>> {
  const result = await createPaymentService(request).read(id);
  return result.ok && result.data.userId !== owner.id
    ? { ok: false, error: { kind: 'session-changed' } }
    : result;
}
export async function topupOrdersRead(
  request: ConsoleRequest,
  owner: ConsoleOwner,
  input: StripeOrderQuery,
): Promise<AuthResult<StripeOrderPage>> {
  const result = await createStripeService(request).list(input);
  return result.ok && result.data.items.some((item) => item.userId !== owner.id)
    ? { ok: false, error: { kind: 'session-changed' } }
    : result;
}
export async function readPaymentOrder(
  owner: ConsoleOwner,
  id: string,
): Promise<ConsoleQueryInitial<PaymentOrder>> {
  const result = await runConsoleQuery(
    (request) => paymentOrderRead(request, owner, id),
    false,
    owner,
  );
  return { owner, result, dataUpdatedAt: Date.now() };
}
export async function readTopupOrders(
  owner: ConsoleOwner,
  input: StripeOrderQuery,
): Promise<ConsoleQueryInitial<StripeOrderPage>> {
  const result = await runConsoleQuery(
    (request) => topupOrdersRead(request, owner, input),
    false,
    owner,
  );
  return { owner, result, dataUpdatedAt: Date.now() };
}
