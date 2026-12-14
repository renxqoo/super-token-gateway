import type { PaymentPreviewLimits } from '../payment-preview-limits';
import { isRecord, hasControlCharacters } from '../validation';
import { isCancelledError } from '@tanstack/react-query';

const kinds = [
  'validation',
  'business',
  'unauthenticated',
  'forbidden',
  'rate-limited',
  'timeout',
  'network',
  'invalid-response',
  'configuration',
  'verification-required',
  'session-changed',
  'unsupported',
  'aborted',
] as const;

const queryFailureFields = [
  'username',
  'password',
  'turnstile',
  'email',
  'verificationCode',
] as const;

export interface QueryFailure {
  kind: (typeof kinds)[number];
  httpStatus?: number;
  upstreamCode?: string;
  previewAmountLimits?: PaymentPreviewLimits;
  retryAfterSeconds?: number;
  field?: (typeof queryFailureFields)[number];
  message?: string;
}

export class QueryReadError extends Error implements QueryFailure {
  readonly kind: QueryFailure['kind'];
  readonly httpStatus?: number;
  readonly upstreamCode?: string;
  readonly previewAmountLimits?: PaymentPreviewLimits;
  readonly retryAfterSeconds?: number;
  readonly field?: QueryFailure['field'];

  constructor(failure: QueryFailure) {
    super(safeMessage(failure.kind, failure.message) ?? '');
    this.name = 'QueryReadError';
    this.kind = failure.kind;
    this.httpStatus = failure.httpStatus;
    this.upstreamCode = failure.upstreamCode;
    this.previewAmountLimits = failure.previewAmountLimits;
    this.retryAfterSeconds = failure.retryAfterSeconds;
    this.field = failure.field;
  }
}

export function parseQueryFailure(value: unknown): QueryFailure | null {
  if (!isRecord(value)) return null;
  const kind = kinds.find((candidate) => candidate === value.kind);
  if (!kind) return null;
  const message = safeMessage(kind, value.message);
  const failure: QueryFailure = { kind, ...(message === null ? {} : { message }) };
  if (
    Number.isInteger(value.httpStatus) &&
    Number(value.httpStatus) >= 100 &&
    Number(value.httpStatus) <= 599
  )
    failure.httpStatus = Number(value.httpStatus);
  if (typeof value.upstreamCode === 'string' && /^[a-z][a-z0-9_]{0,99}$/.test(value.upstreamCode))
    failure.upstreamCode = value.upstreamCode;
  if (
    typeof value.retryAfterSeconds === 'number' &&
    Number.isFinite(value.retryAfterSeconds) &&
    value.retryAfterSeconds >= 0
  )
    failure.retryAfterSeconds = value.retryAfterSeconds;
  const field = queryFailureFields.find((candidate) => value.field === candidate);
  if (field) failure.field = field;
  return failure;
}

function safeMessage(kind: QueryFailure['kind'], value: unknown) {
  if (
    (kind === 'business' || kind === 'rate-limited') &&
    typeof value === 'string' &&
    !hasControlCharacters(value)
  )
    return value.slice(0, 1024);
  return null;
}

export function unwrapQueryResult<T>(value: unknown, parse: (data: unknown) => T): T {
  if (!isRecord(value)) throw new QueryReadError({ kind: 'invalid-response' });
  if (value.ok === false) {
    throw new QueryReadError(parseQueryFailure(value.error) ?? { kind: 'invalid-response' });
  }
  if (value.ok !== true || !Object.hasOwn(value, 'data'))
    throw new QueryReadError({ kind: 'invalid-response' });
  try {
    return parse(value.data);
  } catch (error) {
    if (error instanceof QueryReadError) throw error;
    throw new QueryReadError({ kind: 'invalid-response' });
  }
}

export function isQueryCancellation(error: unknown) {
  return (error instanceof QueryReadError && error.kind === 'aborted') || isCancelledError(error);
}
