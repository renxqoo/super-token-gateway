import 'server-only';
import { runConsoleQuery, type ConsoleOwner } from '../service/server';
import { createPaymentService } from './create-payment-service.server';
import { createStripeService } from './create-stripe-service.server';

export async function readPaymentCapabilities(owner: ConsoleOwner) {
  const result = await runConsoleQuery(
    (request) => createPaymentService(request).capabilities(),
    false,
    owner,
  );
  return { owner, result, dataUpdatedAt: Date.now() };
}

export async function readStripeCapabilities(owner: ConsoleOwner) {
  const result = await runConsoleQuery(
    (request) => createStripeService(request).capabilities(),
    false,
    owner,
  );
  return { owner, result, dataUpdatedAt: Date.now() };
}
