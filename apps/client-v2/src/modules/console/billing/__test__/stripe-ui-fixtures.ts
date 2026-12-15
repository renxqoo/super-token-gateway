import type { TopupOrdersRead } from '../testing/order-query';
import type { AuthResult } from '../../../auth';
import type { LoadTopupPreview } from '../topup-preview-contract';
import { previewData } from '../testing';
export { previewData } from '../testing';
import { vi } from 'vitest';
import type {
  StripeActions,
  StripeCheckout,
  StripeCapabilities,
  StripeOrder,
  StripeOrderPage,
} from '../stripe-contract';

export const stripeCapabilities: StripeCapabilities = {
  enabled: true,
  minQuantity: 1,
  maxQuantity: 10000,
};
export const stripeOrder: StripeOrder = {
  id: '321',
  userId: '42',
  amount: 5,
  amountUsdCents: '500',
  creditMicro: '5000000',
  tradeNo: 'stripe-native-321',
  paymentMethod: 'stripe',
  paymentProvider: 'stripe',
  createdAt: '2026-11-09T08:00:00.000Z',
  completedAt: null,
  status: 'pending',
};
export const stripePage: StripeOrderPage = { page: 1, size: 20, total: 0, items: [] };
export const stripeCheckout =
  'https://checkout.stripe.com/g/pay/cs_test_ui?locale=en#fixture-fragment';

export function cardPurchase(amount: number) {
  return { amount, payment_method: 'stripe' } as const;
}

export function createdCheckout(
  amount: number,
  preview: Partial<StripeCheckout['preview']> = {},
): StripeCheckout {
  return {
    checkoutUrl: stripeCheckout,
    tradeNo: 'ref_75d555dae5bd8608abaccb2df96907a9614f1f0f',
    preview: {
      amount,
      payUsdCents: String(amount * 100),
      expectedCredits: `${amount * 100}.0000`,
      ...preview,
    },
  };
}

export function stripeActions() {
  return {
    capabilities: vi
      .fn<() => Promise<AuthResult<StripeCapabilities>>>()
      .mockResolvedValue({ ok: true, data: stripeCapabilities }),
    preview: vi
      .fn<LoadTopupPreview>()
      .mockImplementation((input) => Promise.resolve({ ok: true, data: previewData(input) })),
    create: vi
      .fn<StripeActions['create']>()
      .mockImplementation(({ amount }) =>
        Promise.resolve({ ok: true, data: createdCheckout(amount) }),
      ),
    list: vi.fn<TopupOrdersRead>().mockResolvedValue({ ok: true, data: stripePage }),
  };
}
