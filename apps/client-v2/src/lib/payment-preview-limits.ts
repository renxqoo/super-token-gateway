import { isRecord } from './validation';

export interface PaymentPreviewLimits {
  provider: 'stripe' | 'nowpayments';
  minimum: string | null;
  maximum: string | null;
  step: string | null;
}

export function isPaymentAmountRejection(code?: string) {
  return (
    code === 'invalid_amount' ||
    code === 'topup_amount_invalid' ||
    code === 'topup_amount_out_of_range' ||
    code === 'topup_amount_step_invalid' ||
    code === 'topup_capacity_exceeded'
  );
}

function isOptionalCents(value: unknown): value is string | null {
  return (
    value === null ||
    (typeof value === 'string' &&
      /^[1-9]\d{0,15}$/.test(value) &&
      BigInt(value) <= BigInt(Number.MAX_SAFE_INTEGER))
  );
}

export function parsePaymentPreviewLimits(
  value: unknown,
  provider: unknown,
): PaymentPreviewLimits | undefined {
  if (
    !isRecord(value) ||
    (provider !== 'stripe' && provider !== 'nowpayments') ||
    value.provider !== provider
  )
    return undefined;
  const { minimum, maximum, step } = value;
  if (
    !isOptionalCents(minimum) ||
    !isOptionalCents(maximum) ||
    !isOptionalCents(step) ||
    (!minimum && !maximum && !step) ||
    (minimum && maximum && BigInt(minimum) > BigInt(maximum))
  )
    return undefined;
  return { provider, minimum, maximum, step };
}
