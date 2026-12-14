import { expect, it, vi } from 'vitest';
import { createKeysService } from '../create-keys-service.server';

const key = {
  id: '7',
  name: 'native',
  enabled: true,
  status: 'active',
  unlimited_budget: true,
  budget_credits: null,
  remaining_credits: null,
  spent_credits: '1.2345',
  models: [],
  expires_at: null,
  created_at: null,
};
it('reads unlimited all-model keys without inventing secrets, reserves or dates', async () => {
  const request = vi.fn(() =>
    Promise.resolve({
      ok: true as const,
      data: { items: [key], total: 1, page: 1, size: 20 },
    }),
  );
  const result = await createKeysService(request).list({ search: 'native' });
  expect(request).toHaveBeenCalledWith({
    path: '/oneaster/v1/keys',
    query: { page: '1', size: '20', keyword: 'native' },
  });
  expect(result).toMatchObject({
    ok: true,
    data: {
      items: [
        {
          maskedKey: null,
          budgetMicro: null,
          reservedMicro: null,
          spentMicro: '12345',
          expiresAt: null,
          createdAt: null,
          models: [],
        },
      ],
    },
  });
});
it('creates unlimited keys with blank models and exact four-place limited budgets', async () => {
  const request = vi.fn(() =>
    Promise.resolve({
      ok: true as const,
      data: { ...key, key: 'sk-abcdefghijklmnopqrstuvwxyz' },
    }),
  );
  expect(
    (await createKeysService(request).create({ name: 'native', budgetMicro: null, models: [] })).ok,
  ).toBe(true);
  expect(request).toHaveBeenLastCalledWith({
    path: '/oneaster/v1/keys',
    method: 'POST',
    body: { name: 'native', budget_credits: null, models: [] },
  });
  await createKeysService(request).create({ name: 'native', budgetMicro: '12345', models: [] });
  expect(request).toHaveBeenLastCalledWith({
    path: '/oneaster/v1/keys',
    method: 'POST',
    body: { name: 'native', budget_credits: '1.2345', models: [] },
  });
});
it('omitted budget and model limits create an unlimited all-model key', async () => {
  const request = vi
    .fn()
    .mockResolvedValue({ ok: true, data: { ...key, key: 'sk-abcdefghijklmnopqrstuvwxyz' } });
  expect((await createKeysService(request).create({ name: 'native' })).ok).toBe(true);
  expect(request).toHaveBeenCalledWith({
    path: '/oneaster/v1/keys',
    method: 'POST',
    body: { name: 'native', budget_credits: null, models: [] },
  });
});
it('preserves native keyword whitespace up to 200 bytes', async () => {
  const request = vi
    .fn()
    .mockResolvedValue({ ok: true, data: { items: [], total: 0, page: 1, size: 20 } });
  expect((await createKeysService(request).list({ search: ' leading ' })).ok).toBe(true);
  expect(request).toHaveBeenCalledWith({
    path: '/oneaster/v1/keys',
    query: { page: '1', size: '20', keyword: ' leading ' },
  });
});
it('native creation enforces 50-byte names and 50 distinct models before transport', async () => {
  const request = vi.fn();
  for (const input of [
    { name: 'x'.repeat(51) },
    { name: 'valid', models: Array.from({ length: 51 }, (_, i) => `m${i}`) },
    { name: 'valid', models: ['same', 'same'] },
    { name: 'valid', models: ['a,b'] },
  ]) {
    expect(await createKeysService(request).create(input)).toEqual({
      ok: false,
      error: { kind: 'validation' },
    });
  }
  expect(request).not.toHaveBeenCalled();
});
it('native future UTC expiry is allowed beyond a year', async () => {
  const request = vi.fn().mockResolvedValue({ ok: false, error: { kind: 'business' } });
  expect(
    await createKeysService(request).create({ name: 'native', expiresAt: '2030-01-01T00:00:00Z' }),
  ).toEqual({ ok: false, error: { kind: 'business' } });
  expect(request).toHaveBeenCalledOnce();
});
it('unsafe native Key identifiers and ASCII control names cannot reach mutation transport', async () => {
  const request = vi.fn();
  expect(await createKeysService(request).revoke('9007199254740993')).toEqual({
    ok: false,
    error: { kind: 'validation' },
  });
  expect(await createKeysService(request).create({ name: 'invalid\tname' })).toEqual({
    ok: false,
    error: { kind: 'validation' },
  });
  expect(request).not.toHaveBeenCalled();
});

it('key list no longer loses the native masked credential or configured expiry', async () => {
  const request = vi.fn().mockResolvedValue({
    ok: true,
    data: {
      items: [{ ...key, masked_key: 'sk-abCD**********wXYZ', expires_at: '2028-06-01T12:00:00Z' }],
      total: 1,
      page: 1,
      size: 20,
    },
  });
  expect(await createKeysService(request).list()).toMatchObject({
    ok: true,
    data: {
      items: [
        {
          maskedKey: 'sk-abCD**********wXYZ',
          expiresAt: '2028-06-01T12:00:00Z',
          reservedMicro: null,
        },
      ],
    },
  });
});

it.each(['sk-abcdefghijklmnopqrstuvwxyz', 'abcd****wxyz', 123, 'sk-abCD**********wXYZ\n'])(
  'unmasked or malformed list credentials cannot reach the browser: %s',
  async (masked_key) => {
    const request = vi.fn().mockResolvedValue({
      ok: true,
      data: { items: [{ ...key, masked_key }], total: 1, page: 1, size: 20 },
    });
    expect(await createKeysService(request).list()).toEqual({
      ok: false,
      error: { kind: 'invalid-response' },
    });
  },
);
