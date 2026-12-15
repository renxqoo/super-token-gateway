import type { ModelPageContent, PlaygroundValue } from './model-page-types';
import { isRecord } from '../../lib/validation';
import { isPlaygroundValue } from './playground-json';
import { validatePlaygroundValue } from './playground-field-validation';
import { effectivePlaygroundFields, type EffectivePlaygroundField } from './variant-inputs';

export type PlaygroundErrorCode =
  | 'required'
  | 'type'
  | 'option'
  | 'range'
  | 'step'
  | 'url'
  | 'unknown'
  | 'variant';
export type PlaygroundValidation =
  | { ok: true; inputs: Record<string, PlaygroundValue>; variantKey: string }
  | { ok: false; errors: Record<string, PlaygroundErrorCode> };

function collectFields(fields: EffectivePlaygroundField[], raw: Record<string, unknown>) {
  const errors: Record<string, PlaygroundErrorCode> = Object.create(null);
  const names = new Set(fields.map((field) => field.name));
  for (const name of Object.keys(raw)) if (!names.has(name)) errors[name] = 'unknown';
  const normalized: Record<string, PlaygroundValue> = Object.create(null);
  for (const field of fields) {
    const value = Object.hasOwn(raw, field.name) ? raw[field.name] : field.defaultValue;
    const error = validatePlaygroundValue(field, value);
    if (error) errors[field.name] = error;
    else if (isPlaygroundValue(value)) normalized[field.name] = value;
  }
  return { normalized, errors };
}

export function validatePlaygroundInputs(
  page: ModelPageContent,
  inputs: unknown,
  variantKey: unknown,
): PlaygroundValidation {
  const errors: Record<string, PlaygroundErrorCode> = Object.create(null);
  if (
    typeof variantKey !== 'string' ||
    (page.variants.length === 0
      ? variantKey !== ''
      : !page.variants.some((variant) => variant.key === variantKey))
  )
    errors.variantKey = 'variant';
  if (!isRecord(inputs)) return { ok: false, errors: { ...errors, inputs: 'type' } };
  const { normalized, errors: fieldErrors } = collectFields(
    effectivePlaygroundFields(page, String(variantKey)),
    inputs,
  );
  Object.assign(errors, fieldErrors);
  return Object.keys(errors).length > 0
    ? { ok: false, errors }
    : { ok: true, inputs: normalized, variantKey: String(variantKey) };
}
