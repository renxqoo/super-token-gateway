import 'server-only';
import { isRecord } from '../../../lib/validation';

export interface UpstreamFailure {
  status: number;
  code?: 'balance' | 'keyQuota' | 'unavailable';
  explicit: boolean;
}

export function classifyUpstreamFailure(status: number, body?: string | null): UpstreamFailure {
  const error = upstreamError(body);
  const { type, code } = error ?? {};
  const tracking =
    type === 'oneaster_error' &&
    ((status === 409 && code !== 'idempotency_conflict') || code === 'intent_storage_unavailable');
  const explicit = status >= 400 && typeof error?.message === 'string' && !tracking;
  const failure: UpstreamFailure =
    status === 402 ? { status: 503, code: 'unavailable', explicit } : { status, explicit };
  if (status === 403 && type === 'new_api_error') {
    if (code === 'insufficient_user_quota') return { ...failure, code: 'balance' };
    if (code === 'pre_consume_token_quota_failed') return { ...failure, code: 'keyQuota' };
  }
  if (status === 403 && code === 'insufficient_quota')
    return { ...failure, status: 503, code: 'unavailable' };
  return failure;
}

function upstreamError(body?: string | null) {
  if (!body || body.length > 16 * 1024) return null;
  try {
    const value: unknown = JSON.parse(body);
    return isRecord(value) && isRecord(value.error) ? value.error : null;
  } catch {
    return null;
  }
}
