import 'server-only';
import { isPlaygroundValue, type PlaygroundJsonValue } from '../../../model-content';
import { isRecord } from '../../../../lib/validation';
import { invalidModel, record } from './model-values.server';

export function parseReferenceValues(value: unknown) {
  return Object.fromEntries(
    Object.entries(record(value)).map(([key, field]) => {
      const input = referenceValue(field);
      if (!isPlaygroundValue(input)) return invalidModel();
      return [key, input];
    }),
  );
}
export function referenceValue(value: unknown): PlaygroundJsonValue {
  if (Array.isArray(value)) return value.map(referenceValue);
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [key, referenceValue(child)]),
    );
  }
  if (value === null || isPlaygroundValue(value)) return value;
  return invalidModel();
}
