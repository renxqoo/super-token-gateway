import 'server-only';
import { asText } from '../../../lib/console-api/atoms';
import type { AuthResult } from '../../auth';
import type { ConsoleRequest } from '../service/server';
import { isRecord } from '../../../lib/validation';
import { isPayCurrency, type PaymentProvider } from './payment-contract';
import type {
  NowPreview,
  StripePreview,
  TopupPreview,
  TopupPreviewInput,
} from './topup-preview-contract';
import { isPreviewPrincipal } from './topup-preview-parser.server';

export function createTopupPreviewService(request: ConsoleRequest) {
  return { preview: (input: unknown) => preview(request, input) };
}

function validProviders(value: unknown): value is PaymentProvider[] | undefined {
  return (
    value === undefined ||
    (Array.isArray(value) &&
      value.length > 0 &&
      value.length <= 2 &&
      new Set(value).size === value.length &&
      value.every((item) => item === 'stripe' || item === 'nowpayments'))
  );
}

function resolveMethod(provider: PaymentProvider, wechat?: true): string {
  if (provider === 'nowpayments') return 'crypto';
  return wechat ? 'wechat_pay' : 'card';
}

function buildBasePreview(data: Record<string, unknown>, amountUsdCents: string) {
  const baseMinor = asText(data.base_amount_minor, amountUsdCents);
  const checkoutMinor = asText(data.checkout_amount_minor, baseMinor);
  const expectedCredits = `${BigInt(baseMinor)}.0000`;
  return {
    baseMinor,
    checkoutMinor,
    baseFields: {
      amountUsdCents: baseMinor,
      currency: 'USD' as const,
      originalPayUsdCents: baseMinor,
      payUsdCents: checkoutMinor,
      discountUsdCents: '0',
      discountRatio: '1.0000',
      expectedCredits,
      creditsPerUsd: 100,
      feeUsdCents: null,
      estimatedNetCredits: null,
      promotionCodesEnabled: false,
      discountReason: 'no_discount' as const,
      finalPaymentAmountAtCheckout: true as const,
    },
  };
}

async function fetchPreviewRecord(
  request: ConsoleRequest,
  provider: PaymentProvider,
  input: TopupPreviewInput,
): Promise<AuthResult<Record<string, unknown>>> {
  const result = await request({
    path: '/api/v1/billing/preview',
    query: {
      provider,
      method: resolveMethod(provider, input.wechat),
      amount_minor: input.amountUsdCents,
      currency: 'USD',
      ...(provider === 'nowpayments' ? { pay_currency: input.payCurrency } : {}),
    },
  });
  if (!result.ok) return result;
  return isRecord(result.data)
    ? { ok: true, data: result.data }
    : { ok: false, error: { kind: 'invalid-response' } };
}

async function loadStripePreview(
  request: ConsoleRequest,
  input: TopupPreviewInput,
): Promise<AuthResult<StripePreview>> {
  const res = await fetchPreviewRecord(request, 'stripe', input);
  if (!res.ok) return res;
  const { baseMinor, checkoutMinor, baseFields } = buildBasePreview(res.data, input.amountUsdCents);
  return {
    ok: true,
    data: {
      ...baseFields,
      provider: 'stripe',
      creditBasis: 'purchased_quota',
      feeMode: null,
      checkoutRequest: {
        amount: Math.max(1, Math.round(Number(baseMinor) / 100)),
        payment_method: 'stripe',
        ...(input.wechat ? { expected_checkout_amount_minor: checkoutMinor } : {}),
      },
    },
  };
}

async function loadNowPreview(
  request: ConsoleRequest,
  input: TopupPreviewInput,
): Promise<AuthResult<NowPreview>> {
  const res = await fetchPreviewRecord(request, 'nowpayments', input);
  if (!res.ok) return res;
  const { baseMinor, baseFields } = buildBasePreview(res.data, input.amountUsdCents);
  const feeMode = res.data.fee_mode === 'customer_pays' ? 'on_top' : 'deduct';
  return {
    ok: true,
    data: {
      ...baseFields,
      provider: 'nowpayments',
      creditBasis: feeMode === 'deduct' ? 'net_settlement' : 'purchased_quota',
      feeMode,
      checkoutRequest: {
        amount_usd_cents: baseMinor,
        pay_currency: input.payCurrency,
        fee_mode: feeMode,
      },
    },
  };
}

async function preview(request: ConsoleRequest, value: unknown): Promise<AuthResult<TopupPreview>> {
  if (
    !isRecord(value) ||
    !isPreviewPrincipal(value.amountUsdCents) ||
    !isPayCurrency(value.payCurrency) ||
    !validProviders(value.providers) ||
    (value.wechat !== undefined &&
      (value.wechat !== true || value.providers?.length !== 1 || value.providers[0] !== 'stripe'))
  ) {
    return { ok: false, error: { kind: 'validation' } };
  }
  const input: TopupPreviewInput = {
    amountUsdCents: value.amountUsdCents,
    payCurrency: value.payCurrency,
    ...(value.wechat === true && { wechat: true }),
  };
  const providers = value.providers ?? ['stripe', 'nowpayments'];
  const methods: TopupPreview['methods'] = {};
  await Promise.all(
    providers.map(async (provider) => {
      if (provider === 'stripe') methods.stripe = await loadStripePreview(request, input);
      else methods.nowpayments = await loadNowPreview(request, input);
    }),
  );
  return {
    ok: true,
    data: { amountUsdCents: input.amountUsdCents, payCurrency: input.payCurrency, methods },
  };
}
