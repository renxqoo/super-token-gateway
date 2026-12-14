'use server';

import type { PaymentIntent, StripePurchase } from '../../modules/console/billing';
import {
  createBillingService,
  createPaymentService,
  createStripeService,
  type CreateInvoiceInput,
} from '../../modules/console/billing/server';
import { runConsoleQuery, type ConsoleOwner } from '../../modules/console/service/server';

export async function createPaymentOrder(owner: ConsoleOwner, intent: PaymentIntent) {
  return runConsoleQuery((request) => createPaymentService(request).create(intent), true, owner);
}

export async function createStripeCheckout(owner: ConsoleOwner, purchase: StripePurchase) {
  return runConsoleQuery(
    (request) => createStripeService(request).create(purchase),
    true,
    owner ?? null,
  );
}

export async function requestInvoiceAction(owner: ConsoleOwner, input: CreateInvoiceInput) {
  return runConsoleQuery(
    (request) => createBillingService(request).requestInvoice(input),
    true,
    owner,
  );
}
