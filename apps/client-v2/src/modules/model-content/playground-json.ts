import type { PlaygroundValue } from './model-page-types';

export const PLAYGROUND_JSON_LIMITS = { characters: 12_000, depth: 8, entries: 256 } as const;
export const PLAYGROUND_RESERVED_KEYS = ['__proto__', 'constructor', 'prototype'] as const;

type JsonValueError = 'type' | 'range';

export function isPlaygroundRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === null || prototype === Object.prototype;
}

export function isPlaygroundKey(key: string) {
  return !PLAYGROUND_RESERVED_KEYS.some((reserved) => key === reserved);
}

function walkJson(
  value: unknown,
  depth: number,
  budget: { entries: number },
): JsonValueError | null {
  if (value === null || ['string', 'boolean'].includes(typeof value)) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? null : 'type';
  if (!Array.isArray(value) && !isPlaygroundRecord(value)) return 'type';
  if (depth > PLAYGROUND_JSON_LIMITS.depth) return 'range';
  const entries = Object.entries(value);
  if (entries.length > PLAYGROUND_JSON_LIMITS.entries) return 'range';
  for (const [key, item] of entries) {
    if (!isPlaygroundKey(key)) return 'type';
    budget.entries += 1;
    if (budget.entries > PLAYGROUND_JSON_LIMITS.entries) return 'range';
    const error = walkJson(item, depth + 1, budget);
    if (error) return error;
  }
  if (Array.isArray(value) && entries.length !== value.length) return 'type';
  return null;
}

export function playgroundValueError(value: unknown): JsonValueError | null {
  if (typeof value === 'string')
    return Array.from(value).length > PLAYGROUND_JSON_LIMITS.characters ? 'range' : null;
  if (typeof value === 'boolean') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? null : 'type';
  if (value === null) return 'type';
  const error = walkJson(value, 1, { entries: 0 });
  if (error) return error;
  try {
    const serialized = JSON.stringify(value);
    return serialized === undefined ||
      Array.from(serialized).length > PLAYGROUND_JSON_LIMITS.characters
      ? 'range'
      : null;
  } catch {
    return 'type';
  }
}

export function isPlaygroundValue(value: unknown): value is PlaygroundValue {
  return playgroundValueError(value) === null;
}
