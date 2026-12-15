import { hasControlCharacters } from '../../../lib/validation';
import type { CoreKey, KeyModelOption, KeysPageData, KeysQuery } from './core-keys-contract';
import {
  isKeyDate,
  isKeyID,
  isKeyInteger,
  isKeyLabel,
  isKeyModelModality,
  isKeyModels,
  isKeyRecord,
  isKeyStatus,
  validKeysQuery,
} from './core-key-validation';

export function keysParameters(input: KeysQuery) {
  return {
    page: input.page ?? 1,
    size: input.size ?? 20,
    ...(input.search ? { search: input.search } : {}),
    ...(input.model ? { model: input.model } : {}),
    ...(input.status && input.status !== 'all' ? { status: input.status } : {}),
  };
}

function maskedKey(value: unknown): value is string | null {
  return (
    value === null ||
    (typeof value === 'string' &&
      value.length > 0 &&
      value.length <= 128 &&
      !hasControlCharacters(value))
  );
}

export function parseKeysParameters(parameters: URLSearchParams): KeysQuery | null {
  const input: Record<string, unknown> = {};
  for (const [key, value] of parameters) {
    if (!['page', 'size', 'search', 'model', 'status'].includes(key) || key in input) return null;
    if (key === 'page' || key === 'size') {
      if (!/^[1-9][0-9]*$/.test(value)) return null;
      input[key] = Number(value);
    } else input[key] = value;
  }
  return validKeysQuery(input) ? input : null;
}

function nullableDate(value: unknown): value is string | null {
  return value === null || isKeyDate(value);
}

function nullableInteger(value: unknown): value is string | null {
  return value === null || isKeyInteger(value);
}

function parseKey(value: unknown): CoreKey {
  if (
    !isKeyRecord(value) ||
    !isKeyID(value.id) ||
    !isKeyLabel(value.name, 80) ||
    !maskedKey(value.maskedKey) ||
    typeof value.enabled !== 'boolean' ||
    !nullableDate(value.createdAt) ||
    !nullableDate(value.expiresAt) ||
    !nullableDate(value.revokedAt) ||
    !nullableInteger(value.budgetMicro) ||
    !isKeyInteger(value.spentMicro) ||
    !nullableInteger(value.reservedMicro) ||
    !isKeyModels(value.models) ||
    !isKeyStatus(value.status)
  )
    throw new Error('Invalid key');
  return {
    id: value.id,
    name: value.name,
    maskedKey: value.maskedKey,
    enabled: value.enabled,
    createdAt: value.createdAt,
    expiresAt: value.expiresAt,
    revokedAt: value.revokedAt,
    budgetMicro: value.budgetMicro,
    spentMicro: value.spentMicro,
    reservedMicro: value.reservedMicro,
    models: value.models,
    status: value.status,
  };
}

export function parseKeysPage(value: unknown, input: KeysQuery): KeysPageData {
  const { page, size } = keysParameters(input);
  if (
    !isKeyRecord(value) ||
    value.page !== page ||
    value.size !== size ||
    !isKeyInteger(value.total) ||
    !Array.isArray(value.items) ||
    value.items.length > size ||
    BigInt(value.total) < BigInt(value.items.length)
  )
    throw new Error('Invalid keys page');
  const items = value.items.map(parseKey);
  if (new Set(items.map((item) => item.id)).size !== items.length) throw new Error('Duplicate key');
  return { page, size, total: value.total, items };
}

export function parseKeyModels(value: unknown): KeyModelOption[] {
  if (!Array.isArray(value)) throw new Error('Invalid key models');
  const models = value.map((model: unknown): KeyModelOption => {
    if (!isKeyRecord(model) || !isKeyLabel(model.id, 200) || typeof model.available !== 'boolean')
      throw new Error('Invalid key model');
    const option: KeyModelOption = { id: model.id, available: model.available };
    if (model.vendor !== undefined) {
      if (!isKeyLabel(model.vendor, 80)) throw new Error('Invalid key model');
      option.vendor = model.vendor;
    }
    if (model.displayName !== undefined) {
      if (!isKeyLabel(model.displayName, 128)) throw new Error('Invalid key model');
      option.displayName = model.displayName;
    }
    if (model.modality !== undefined) {
      if (!isKeyModelModality(model.modality)) throw new Error('Invalid key model');
      option.modality = model.modality;
    }
    return option;
  });
  if (new Set(models.map((model) => model.id)).size !== models.length)
    throw new Error('Duplicate model');
  return models;
}
