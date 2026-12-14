import type { EffectivePlaygroundField } from './variant-inputs';
import type { PlaygroundErrorCode } from './playground-validation';
import { isPlaygroundRecord, playgroundValueError } from './playground-json';

function validateNumber(
  field: EffectivePlaygroundField,
  value: unknown,
): PlaygroundErrorCode | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'type';
  if (
    (field.min !== undefined && value < field.min) ||
    (field.max !== undefined && value > field.max)
  )
    return 'range';
  if (field.step !== undefined) {
    const steps = (value - (field.stepBase ?? field.min ?? 0)) / field.step;
    if (!Number.isFinite(steps) || Math.abs(steps - Math.round(steps)) > 1e-7) return 'step';
  }
  return null;
}

function validateUrl(value: string): PlaygroundErrorCode | null {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password) return 'url';
    const host = url.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      ['.localhost', '.local', '.internal', '.test', '.example', '.invalid'].some((suffix) =>
        host.endsWith(suffix),
      ) ||
      /^\d+(?:\.\d+){3}$/.test(host) ||
      host.includes(':') ||
      !host.includes('.')
    )
      return 'url';
  } catch {
    return 'url';
  }
  return null;
}

function validateStructured(
  field: EffectivePlaygroundField,
  value: unknown,
): PlaygroundErrorCode | null {
  if (value === undefined) return field.required ? 'required' : null;
  let count: number;
  if (field.type === 'array') {
    if (!Array.isArray(value)) return 'type';
    count = value.length;
  } else {
    if (!isPlaygroundRecord(value)) return 'type';
    count = Object.keys(value).length;
  }
  const error = playgroundValueError(value);
  if (error) return error;
  if (field.required && count === 0) return 'required';
  return (field.min !== undefined && count < field.min) ||
    (field.max !== undefined && count > field.max)
    ? 'range'
    : null;
}

export function validatePlaygroundValue(
  field: EffectivePlaygroundField,
  value: unknown,
): PlaygroundErrorCode | null {
  if (field.disabled) return value === undefined ? null : 'option';
  if (
    field.allowedValues !== undefined &&
    value !== undefined &&
    !field.allowedValues.some((allowed) => allowed === value)
  )
    return 'option';
  if (field.type === 'array' || field.type === 'object') return validateStructured(field, value);
  if (value === undefined) return field.required ? 'required' : null;
  if (value === null) return 'type';
  if (field.type === 'boolean') return typeof value === 'boolean' ? null : 'type';
  if (field.type === 'number') return validateNumber(field, value);
  return validateText(field, value);
}

function validateText(field: EffectivePlaygroundField, value: unknown): PlaygroundErrorCode | null {
  if (typeof value !== 'string') return 'type';
  if (Array.from(value).length > 12_000) return 'range';
  if (field.required && !value.trim()) return 'required';
  if (field.type === 'select')
    return field.options?.some((option) => option.value === value) ? null : 'option';
  return field.type === 'url' ? validateUrl(value) : null;
}
