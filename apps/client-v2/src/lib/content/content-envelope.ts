import { isRecord } from '../validation';
import { ContentReadError } from './content-error';

export function parseContentEnvelope(value: unknown, expectedLocale?: string) {
  if (
    !isRecord(value) ||
    !isPublicContract(value.contractVersion) ||
    typeof value.locale !== 'string' ||
    value.locale.length > 100 ||
    typeof value.revision !== 'string' ||
    !/^[a-f0-9]{64}$/.test(value.revision) ||
    !isRecord(value.data)
  )
    throw new ContentReadError('invalid-response');
  try {
    if (
      Intl.getCanonicalLocales(value.locale)[0] !== value.locale ||
      (expectedLocale !== undefined && value.locale !== expectedLocale)
    )
      throw new ContentReadError('invalid-response');
  } catch {
    throw new ContentReadError('invalid-response');
  }
  return {
    contractVersion: value.contractVersion,
    locale: value.locale,
    revision: value.revision,
    data: value.data,
  };
}

export function isPublicContract(value: unknown): value is 'oneaster-public.v3' {
  return value === 'oneaster-public.v3';
}
