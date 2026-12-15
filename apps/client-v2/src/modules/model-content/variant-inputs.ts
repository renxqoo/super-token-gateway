import type {
  ModelPageContent,
  PlaygroundField,
  PlaygroundPrimitive,
  PlaygroundValue,
  VariantInputConstraint,
} from './model-page-types';
import { validatePlaygroundValue } from './playground-field-validation';
import { isRecord } from '../../lib/validation';

export interface EffectivePlaygroundField extends PlaygroundField {
  allowedValues?: PlaygroundPrimitive[];
  disabled?: boolean;
  stepBase?: number;
}

export function effectivePlaygroundFields(
  page: ModelPageContent,
  variantKey: string,
): EffectivePlaygroundField[] {
  const constraints =
    page.variants.find((variant) => variant.key === variantKey)?.inputConstraints ?? [];
  return page.playground.fields.map((field) => {
    const constraint = constraints.find((item) => item.field === field.name);
    if (!constraint) return field;
    const effective: EffectivePlaygroundField = { ...field, stepBase: field.min ?? 0 };
    if (constraint.required !== undefined) effective.required = constraint.required;
    if (constraint.min !== undefined)
      effective.min = Math.max(field.min ?? -Infinity, constraint.min);
    if (constraint.max !== undefined)
      effective.max = Math.min(field.max ?? Infinity, constraint.max);
    if (constraint.allowedValues !== undefined) {
      effective.allowedValues = constraint.allowedValues;
      effective.disabled = constraint.allowedValues.length === 0;
      if (field.type === 'select')
        effective.options = field.options?.filter((option) =>
          constraint.allowedValues?.includes(option.value),
        );
    }
    if (effective.disabled) delete effective.defaultValue;
    else if (
      effective.defaultValue !== undefined &&
      validatePlaygroundValue(effective, effective.defaultValue)
    ) {
      const replacement = fallbackValues(effective).find(
        (value) => value !== undefined && !validatePlaygroundValue(effective, value),
      );
      if (replacement === undefined) delete effective.defaultValue;
      else effective.defaultValue = replacement;
    }
    return effective;
  });
}

function primitive(value: unknown): value is PlaygroundPrimitive {
  return (
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
  );
}

export function parseVariantInputConstraints(value: unknown): VariantInputConstraint[] | undefined {
  if (value == null) return undefined;
  if (!Array.isArray(value) || value.length > 200)
    throw new Error('Invalid CMS variant constraints');
  return value.map((item) => {
    if (
      !isRecord(item) ||
      Object.keys(item).some(
        (key) => !['field', 'required', 'allowedValues', 'min', 'max'].includes(key),
      ) ||
      typeof item.field !== 'string'
    )
      throw new Error('Invalid CMS variant constraint');
    const result: VariantInputConstraint = { field: item.field };
    if (item.required !== undefined) {
      if (typeof item.required !== 'boolean') throw new Error('Invalid CMS variant required flag');
      result.required = item.required;
    }
    if (item.allowedValues !== undefined) {
      if (
        !Array.isArray(item.allowedValues) ||
        item.allowedValues.length > 256 ||
        !item.allowedValues.every(primitive) ||
        new Set(item.allowedValues).size !== item.allowedValues.length
      )
        throw new Error('Invalid CMS variant allowed values');
      result.allowedValues = item.allowedValues;
    }
    for (const bound of ['min', 'max'] as const) {
      const amount = item[bound];
      if (amount !== undefined) {
        if (typeof amount !== 'number' || !Number.isFinite(amount))
          throw new Error('Invalid CMS variant bound');
        result[bound] = amount;
      }
    }
    return result;
  });
}

function validateConstraintBounds(
  field: PlaygroundField,
  effective: EffectivePlaygroundField,
  constraint: VariantInputConstraint,
) {
  if (constraint.min !== undefined || constraint.max !== undefined) {
    if (!['number', 'array', 'object'].includes(field.type))
      throw new Error('Invalid CMS variant range');
    if (
      field.type !== 'number' &&
      [constraint.min, constraint.max].some(
        (bound) => bound !== undefined && (!Number.isInteger(bound) || bound < 0),
      )
    )
      throw new Error('Invalid CMS variant count');
  }
  if (effective.min !== undefined && effective.max !== undefined && effective.min > effective.max)
    throw new Error('Empty CMS variant range');
  if (
    effective.required &&
    (effective.disabled || (['array', 'object'].includes(field.type) && (effective.max ?? 1) < 1))
  )
    throw new Error('Required CMS variant input is disabled');
  validateConstraintChoices(field, effective, constraint);
  validateRequiredIntersection(effective);
}

function validateRequiredIntersection(field: EffectivePlaygroundField) {
  if (!field.required) return;
  if (
    field.type === 'number' &&
    !fallbackValues(field).some((value) => !validatePlaygroundValue(field, value))
  )
    throw new Error('Empty CMS variant numeric intersection');
  if (['array', 'object'].includes(field.type) && (field.min ?? 0) > 256)
    throw new Error('Empty CMS variant structured intersection');
}

function validateConstraintChoices(
  field: PlaygroundField,
  effective: EffectivePlaygroundField,
  constraint: VariantInputConstraint,
) {
  if (constraint.allowedValues !== undefined) {
    if (['array', 'object'].includes(field.type) && constraint.allowedValues.length > 0)
      throw new Error('Structured CMS inputs cannot have primitive choices');
    for (const value of constraint.allowedValues)
      if (validatePlaygroundValue(effective, value)) throw new Error('Invalid CMS variant choice');
  }
  if (effective.required && field.type === 'select' && !effective.options?.length)
    throw new Error('Empty CMS variant choices');
}

export function validateVariantInputConstraints(page: ModelPageContent) {
  for (const variant of page.variants) {
    const constraints = variant.inputConstraints ?? [];
    if (new Set(constraints.map((item) => item.field)).size !== constraints.length)
      throw new Error('Duplicate CMS variant field');
    const effective = effectivePlaygroundFields(page, variant.key);
    for (const constraint of constraints) {
      const field = page.playground.fields.find((item) => item.name === constraint.field);
      const resolved = effective.find((item) => item.name === constraint.field);
      if (!field || !resolved) throw new Error('Unknown CMS variant field');
      validateConstraintBounds(field, resolved, constraint);
    }
  }
}

function fallbackValues(field: EffectivePlaygroundField): (PlaygroundValue | undefined)[] {
  const candidates: (PlaygroundValue | undefined)[] = [
    field.defaultValue,
    ...(field.allowedValues ?? []),
    ...(field.options?.map((option) => option.value) ?? []),
  ];
  if (field.type === 'number') {
    const base = field.stepBase ?? field.min ?? 0;
    const floor = field.min ?? Math.min(0, field.max ?? 0);
    candidates.push(
      field.step ? base + Math.ceil((floor - base) / field.step) * field.step : floor,
    );
  }
  if (field.type === 'array') candidates.push([]);
  if (field.type === 'object') candidates.push({});
  if (field.type === 'boolean') candidates.push(false, true);
  if (!field.required) candidates.push(undefined);
  return candidates;
}

export function reconcileVariantInputs(
  page: ModelPageContent,
  values: Record<string, PlaygroundValue>,
  variantKey: string,
) {
  const next = new Map(Object.entries(values));
  for (const field of effectivePlaygroundFields(page, variantKey)) {
    if (field.disabled) {
      next.delete(field.name);
      continue;
    }
    if (!validatePlaygroundValue(field, next.get(field.name))) continue;
    const candidates = fallbackValues(field);
    const index = candidates.findIndex((value) => !validatePlaygroundValue(field, value));
    if (index < 0) continue;
    const value = candidates[index];
    if (value === undefined) next.delete(field.name);
    else next.set(field.name, value);
  }
  return Object.fromEntries(next);
}
