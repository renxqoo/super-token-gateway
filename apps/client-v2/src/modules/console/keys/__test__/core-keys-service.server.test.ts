import { expect, test, vi } from 'vitest';
import { createKeysService } from '../server';

const key = {
  id: '9007199254740991',
  user_id: '9007199254740995',
  name: 'Production',
  masked_key: null,
  enabled: true,
  expires_at: '2027-01-01T00:00:00Z',
  unlimited_budget: false,
  budget_credits: '100000000000.0000',
  spent_credits: '0.0001',
  reserved_micro: '2',
  models: ['test/model'],
  revoked_at: null,
  created_at: '2026-10-23T00:00:00Z',
  config_version: 1,
  status: 'active',
};

function page(items: unknown[] = [key]) {
  return { items, total: '9007199254740991', page: 2, size: 20 };
}

test('Core key search retains large ids and paginated totals without downloading the first hundred keys', async () => {
  const request = vi.fn().mockResolvedValue({ ok: true, data: page() });
  const result = await createKeysService(request).list({
    page: 2,
    size: 20,
    search: 'Production',
  });
  expect(request).toHaveBeenCalledExactlyOnceWith({
    path: '/oneaster/v1/keys',
    query: { page: '2', size: '20', keyword: 'Production' },
  });
  expect(result).toMatchObject({
    ok: true,
    data: {
      total: '9007199254740991',
      page: 2,
      items: [{ id: '9007199254740991', spentMicro: '1', budgetMicro: '1000000000000000' }],
    },
  });
  expect(JSON.stringify(result)).not.toContain('user_id');
  expect(JSON.stringify(result)).not.toContain('config_version');
});

test.each(['disabled', 'expired', 'revoked', 'exhausted'])(
  'Core keys preserve the backend %s status',
  async (status) => {
    const request = vi.fn().mockResolvedValue({ ok: true, data: page([{ ...key, status }]) });
    expect(await createKeysService(request).list({ page: 2 })).toMatchObject({
      ok: true,
      data: { items: [{ status }] },
    });
  },
);

test.each([
  { ...page(), total: 1.5 },
  { ...page(), page: 1 },
  { ...page(), items: [{ ...key, status: 'pending' }] },
  { ...page(), items: [{ ...key, spent_credits: '-1' }] },
  { ...page(), items: [{ ...key, budget_credits: 100 }] },
  { ...page(), items: [{ ...key, models: [null] }] },
  { ...page(), items: [{ ...key, expires_at: 'tomorrow' }] },
])('malformed key DTOs produce an invalid response instead of demo data', async (data) => {
  const request = vi.fn().mockResolvedValue({ ok: true, data });
  expect(await createKeysService(request).list({ page: 2 })).toEqual({
    ok: false,
    error: { kind: 'invalid-response' },
  });
});

test('creating a key sends only the C end contract and exposes a secret only in its one time result', async () => {
  const request = vi.fn().mockResolvedValue({
    ok: true,
    data: {
      ...key,
      id: '42',
      key: 'sk-1234567890123456789012345678901234567890123',
      masked_key: null,
      expires_at: '2027-01-01T00:00:00Z',
      show_once: true,
    },
  });
  const input = {
    name: 'Production',
    budgetMicro: '1',
    models: ['test/model'],
    expiresAt: '2027-01-01T00:00:00Z',
  };
  const result = await createKeysService(request).create(input);
  expect(request).toHaveBeenCalledExactlyOnceWith({
    path: '/oneaster/v1/keys',
    method: 'POST',
    body: {
      name: 'Production',
      budget_credits: '0.0001',
      models: ['test/model'],
      expires_at: '2027-01-01T00:00:00Z',
    },
  });
  expect(result).toEqual({
    ok: true,
    data: {
      id: '42',
      secret: 'sk-1234567890123456789012345678901234567890123',
      maskedKey: null,
      expiresAt: '2027-01-01T00:00:00Z',
    },
  });
});

test.each([
  { name: '🌟'.repeat(13), budgetMicro: '1', models: ['test/model'] },
  { name: 'Production', budgetMicro: '0', models: ['test/model'] },
  { name: 'Production', budgetMicro: '9007199254740992', models: ['test/model'] },
  { name: 'Production', budgetMicro: '1', models: ['invalid\nmodel'] },
  {
    name: 'Production',
    budgetMicro: '1',
    models: ['test/model'],
    expiresAt: '2000-01-01T00:00:00Z',
  },
])('invalid creation input never reaches the authenticated request port', async (input) => {
  const request = vi.fn();
  expect(await createKeysService(request).create(input)).toEqual({
    ok: false,
    error: { kind: 'validation' },
  });
  expect(request).not.toHaveBeenCalled();
});

test('a key with fifty models reaches Core and remains readable in search results', async () => {
  const models = Array.from({ length: 50 }, (_, index) => `model-${index}`);
  const request = vi.fn().mockResolvedValueOnce({
    ok: true,
    data: {
      ...key,
      id: '42',
      key: 'sk-1234567890123456789012345678901234567890123',
      masked_key: null,
      expires_at: '2027-01-01T00:00:00Z',
      show_once: true,
    },
  });
  const service = createKeysService(request);
  expect(await service.create({ name: 'Production', budgetMicro: '1', models })).toMatchObject({
    ok: true,
  });
  expect(request).toHaveBeenCalledExactlyOnceWith({
    path: '/oneaster/v1/keys',
    method: 'POST',
    body: { name: 'Production', budget_credits: '0.0001', models },
  });
  request.mockResolvedValueOnce({ ok: true, data: page([{ ...key, models }]) });
  expect(await service.list({ page: 2 })).toMatchObject({
    ok: true,
    data: { items: [{ models }] },
  });
});

test('the client blocks more than fifty models before transport', async () => {
  const request = vi.fn().mockResolvedValue({ ok: false, error: { kind: 'validation' } });
  const models = Array.from({ length: 51 }, (_, index) => `model-${index}`);
  expect(
    await createKeysService(request).create({ name: 'Production', budgetMicro: '1', models }),
  ).toEqual({ ok: false, error: { kind: 'validation' } });
  expect(request).not.toHaveBeenCalled();
});

test('the fifty byte name boundary allows twelve stars and rejects malformed one time responses', async () => {
  const request = vi.fn().mockResolvedValue({
    ok: true,
    data: {
      ...key,
      id: '42',
      masked_key: null,
      expires_at: '2027-01-01T00:00:00Z',
      key: 'invalid-secret',
    },
  });
  expect(
    await createKeysService(request).create({
      name: '🌟'.repeat(12),
      budgetMicro: '1',
      models: ['test/model'],
    }),
  ).toEqual({ ok: false, error: { kind: 'invalid-response' } });
  expect(request).toHaveBeenCalledOnce();
});

test('revocation uses the current customer endpoint and requires a null acknowledgement', async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce({ ok: true, data: { deleted: true } })
    .mockResolvedValueOnce({ ok: true, data: true });
  expect(await createKeysService(request).revoke('42')).toEqual({ ok: true, data: null });
  expect(request).toHaveBeenNthCalledWith(1, { path: '/oneaster/v1/keys/42', method: 'DELETE' });
  expect(await createKeysService(request).revoke('42')).toEqual({
    ok: false,
    error: { kind: 'invalid-response' },
  });
  expect(await createKeysService(request).revoke('../admin/users')).toEqual({
    ok: false,
    error: { kind: 'validation' },
  });
  expect(request).toHaveBeenCalledTimes(2);
});

test('upstream authorization and network errors survive key operations without fallback or automatic creation retries', async () => {
  const failure = { ok: false, error: { kind: 'unauthenticated' } };
  const request = vi.fn().mockResolvedValue(failure);
  expect(await createKeysService(request).list()).toEqual(failure);
  expect(
    await createKeysService(request).create({
      name: 'Production',
      budgetMicro: '1',
      models: ['test/model'],
    }),
  ).toEqual(failure);
  expect(await createKeysService(request).revoke('42')).toEqual(failure);
  expect(request).toHaveBeenCalledTimes(3);
});

test.each([
  null,
  [],
  { page: 0 },
  { page: 1000001 },
  { page: 1.5 },
  { size: 0 },
  { size: 101 },
  { search: 'x'.repeat(201) },
  { search: 'invalid\nquery' },
  { model: 'x'.repeat(201) },
  { status: 'pending' },
])('invalid or unbounded key search cannot reach the server', async (input) => {
  const request = vi.fn();
  const service = createKeysService(request);
  expect(await Reflect.apply(service.list, undefined, [input])).toEqual({
    ok: false,
    error: { kind: 'validation' },
  });
  expect(request).not.toHaveBeenCalled();
});

test('empty key search omits filters and preserves the server default page size', async () => {
  const request = vi
    .fn()
    .mockResolvedValue({ ok: true, data: { items: [], total: '0', page: 1, size: 20 } });
  expect(await createKeysService(request).list({ search: '', model: '', status: 'all' })).toEqual({
    ok: true,
    data: { items: [], total: '0', page: 1, size: 20 },
  });
  expect(request).toHaveBeenCalledExactlyOnceWith({
    path: '/oneaster/v1/keys',
    query: { page: '1', size: '20' },
  });
});

test.each([
  { ...page(), items: [key, key] },
  { ...page(), items: [{ ...key, spent_credits: '1e2' }] },
  { ...page(), items: [{ ...key, name: 'Invalid\nName' }] },
  { ...page(), items: [{ ...key, spent_credits: 'not an integer' }] },
  { ...page(), items: [{ ...key, created_at: 'invalid' }] },
  { ...page(), total: '0' },
  { ...page(), items: Array.from({ length: 21 }, () => key) },
])('unsafe key lists cannot become visible credentials or misleading pages', async (data) => {
  const request = vi.fn().mockResolvedValue({ ok: true, data });
  expect(await createKeysService(request).list({ page: 2 })).toEqual({
    ok: false,
    error: { kind: 'invalid-response' },
  });
});

test('creation accepts the maximum positive budget and default expiry without inventing fields', async () => {
  const request = vi.fn().mockResolvedValue({
    ok: true,
    data: {
      ...key,
      id: '42',
      key: 'sk-1234567890123456789012345678901234567890123',
      masked_key: null,
      expires_at: '2027-01-01T00:00:00Z',
      show_once: true,
    },
  });
  expect(
    await createKeysService(request).create({
      name: '🌟'.repeat(12),
      budgetMicro: '1000000000000000',
      models: ['test/model'],
    }),
  ).toMatchObject({ ok: true });
  expect(request).toHaveBeenCalledExactlyOnceWith({
    path: '/oneaster/v1/keys',
    method: 'POST',
    body: { name: '🌟'.repeat(12), budget_credits: '100000000000.0000', models: ['test/model'] },
  });
});

test('future UTC expiry beyond one year remains valid', async () => {
  const now = Date.parse('2026-10-23T00:00:00Z');
  vi.spyOn(Date, 'now').mockReturnValue(now);
  const request = vi.fn().mockResolvedValue({ ok: false, error: { kind: 'business' } });
  const service = createKeysService(request);
  expect(
    await service.create({
      name: 'Project',
      budgetMicro: '1',
      models: ['test/model'],
      expiresAt: new Date(now + 365 * 86400000).toISOString(),
    }),
  ).toEqual({ ok: false, error: { kind: 'business' } });
  expect(
    await service.create({
      name: 'Project',
      budgetMicro: '1',
      models: ['test/model'],
      expiresAt: '2030-01-01T00:00:00+08:00',
    }),
  ).toEqual({ ok: false, error: { kind: 'validation' } });
  expect(request).toHaveBeenCalledOnce();
});
