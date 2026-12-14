import { accountSessionStorageScope } from '../../../lib/account-session-storage';
import { createUuid } from '../../../lib/create-uuid';
import { isRecord, isUuid } from '../../../lib/validation';
import type { StripeQuote } from './stripe-contract';
import { notifyStripeAttemptResult } from './stripe-attempt-events';
import { isStripeTradeNo, parseStripeQuote } from './stripe-values';

export function stripeAttemptScope(owner: { id: string; issuer?: string }) {
  return `${accountSessionStorageScope(owner)}stripe-attempt`;
}

function readAttempt(scope: string) {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(scope) ?? 'null');
    return isRecord(value) && value.attempted === true ? value : null;
  } catch {
    return null;
  }
}

export function hasStripeAttempt(scope: string) {
  return readAttempt(scope) !== null;
}

export function readStripeTradeNo(scope: string) {
  return readStripeReceipt(scope)?.tradeNo ?? null;
}

export function readStripeReceipt(scope: string) {
  const attempt = readAttempt(scope);
  if (!attempt || !isStripeTradeNo(attempt.tradeNo)) return null;
  const quote = isRecord(attempt.quote)
    ? parseStripeQuote(attempt.quote.payUsdCents, attempt.quote.expectedCredits)
    : null;
  return { tradeNo: attempt.tradeNo, quote };
}

export function readStripePendingAttempt(scope: string) {
  const attempt = readAttempt(scope);
  return attempt && attempt.tradeNo === undefined && isUuid(attempt.attemptId)
    ? attempt.attemptId
    : null;
}

export function clearStripePendingAttempt(scope: string, attemptId: string) {
  if (readStripePendingAttempt(scope) !== attemptId || !writeAttempt(scope, null)) return false;
  notifyStripeAttemptResult(scope);
  return true;
}

function writeAttempt(
  scope: string,
  attempt: { attempted: true; attemptId?: string; tradeNo?: string; quote?: StripeQuote } | null,
) {
  try {
    const value = attempt && JSON.stringify(attempt);
    if (value === null) sessionStorage.removeItem(scope);
    else sessionStorage.setItem(scope, value);
    return sessionStorage.getItem(scope) === value;
  } catch {
    return false;
  }
}

export function saveStripeAttempt(scope: string, attempted: boolean) {
  return writeAttempt(scope, attempted ? { attempted: true } : null);
}

export function beginStripeAttempt(scope: string) {
  const attemptId = createUuid();
  return writeAttempt(scope, { attempted: true, attemptId }) ? attemptId : null;
}

export function recordStripeOrder(
  scope: string,
  attemptId: string,
  { tradeNo, quote: accepted }: { tradeNo: string; quote?: StripeQuote },
) {
  const attempt = readAttempt(scope);
  if (!attempt || !isStripeTradeNo(tradeNo)) return false;
  if (attempt.tradeNo !== undefined) {
    if (attempt.tradeNo !== tradeNo) return false;
    if (!accepted) return true;
  } else if (attempt.attemptId !== attemptId) return false;
  const quote = accepted && parseStripeQuote(accepted.payUsdCents, accepted.expectedCredits);
  if (accepted && !quote) return false;
  const saved = writeAttempt(scope, { attempted: true, tradeNo, ...(quote && { quote }) });
  if (saved) notifyStripeAttemptResult(scope);
  return saved;
}
