import { isFeeMode } from './topup-preview-contract';
import { isRecord, isUuid } from '../../../lib/validation';
import { isDecimalInteger } from '../../../lib/credits';
import { accountSessionStorageScope } from '../../../lib/account-session-storage';
import { isPayCurrency, type PaymentIntent } from './payment-contract';

export function paymentIntentScope(owner: { id: string; issuer?: string }) {
  return `${accountSessionStorageScope(owner)}payment-intent`;
}

export function readPaymentIntent(scope: string): PaymentIntent | null {
  try {
    const raw = sessionStorage.getItem(scope);
    if (!raw || raw.length > 1024) return null;
    const value: unknown = JSON.parse(raw);
    if (
      !isRecord(value) ||
      !isUuid(value.key) ||
      !isDecimalInteger(value.amountUsdCents) ||
      value.amountUsdCents === '0' ||
      !isPayCurrency(value.payCurrency) ||
      (value.feeMode !== undefined && !isFeeMode(value.feeMode)) ||
      (value.orderId !== undefined && !isUuid(value.orderId))
    )
      return null;
    return {
      key: value.key,
      amountUsdCents: value.amountUsdCents,
      payCurrency: value.payCurrency,
      ...(value.feeMode === undefined ? {} : { feeMode: value.feeMode }),
      ...(value.orderId === undefined ? {} : { orderId: value.orderId }),
    };
  } catch {
    return null;
  }
}

export function savePaymentIntent(scope: string, intent: PaymentIntent | null) {
  try {
    if (intent)
      sessionStorage.setItem(
        scope,
        JSON.stringify({
          key: intent.key,
          amountUsdCents: intent.amountUsdCents,
          payCurrency: intent.payCurrency,
          ...(intent.feeMode === undefined ? {} : { feeMode: intent.feeMode }),
          ...(intent.orderId ? { orderId: intent.orderId } : {}),
        }),
      );
    else sessionStorage.removeItem(scope);
    return true;
  } catch {
    return false;
  }
}

export function hasLegacyPaymentIntent(scope: string) {
  try {
    const raw = sessionStorage.getItem(scope);
    if (!raw || raw.length > 1024) return false;
    const value: unknown = JSON.parse(raw);
    return (
      isRecord(value) &&
      isUuid(value.key) &&
      isDecimalInteger(value.amountUsdCents) &&
      value.amountUsdCents !== '0' &&
      value.payCurrency === undefined &&
      value.orderId === undefined
    );
  } catch {
    return false;
  }
}
