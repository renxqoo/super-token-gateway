import { afterEach, expect, test } from 'vitest';
import { createUuid } from '../create-uuid';

const webCrypto = crypto;
const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
afterEach(() => {
  if (descriptor) Object.defineProperty(globalThis, 'crypto', descriptor);
  else Reflect.deleteProperty(globalThis, 'crypto');
});

test.each([
  [0, '00000000-0000-4000-8000-000000000000'],
  [255, 'ffffffff-ffff-4fff-bfff-ffffffffffff'],
] as const)(
  'UUIDs preserve version, variant and zero padding with random bytes %i',
  (byte, expected) => {
    Object.defineProperty(globalThis, 'crypto', {
      configurable: true,
      value: { getRandomValues: (array: Uint8Array) => array.fill(byte) },
    });
    expect(createUuid()).toBe(expected);
  },
);

test('HTTP IP access generates distinct UUIDs when crypto.randomUUID is unavailable', () => {
  Object.defineProperty(globalThis, 'crypto', {
    configurable: true,
    value: { getRandomValues: webCrypto.getRandomValues.bind(webCrypto) },
  });
  const ids = Array.from({ length: 1000 }, () => createUuid());
  expect(new Set(ids).size).toBe(ids.length);
  for (const id of ids)
    expect(id).toMatch(/^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/);
});
