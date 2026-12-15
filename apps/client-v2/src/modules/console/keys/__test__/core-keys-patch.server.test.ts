import { expect, test, vi } from 'vitest';
import { createKeysService } from '../server';

const key = {
  id: '42',
  user_id: '9007199254740995',
  name: 'Production',
  masked_key: null,
  enabled: true,
  expires_at: '2027-01-01T00:00:00Z',
  unlimited_budget: false,
  budget_credits: '100.0000',
  spent_credits: '0.0001',
  models: ['test/model'],
  revoked_at: null,
  created_at: '2026-10-23T00:00:00Z',
  config_version: 1,
  status: 'active',
};

test('setEnabled sends only a boolean PATCH body, validates ids, and parses the updated key metadata', async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce({
      ok: true,
      data: { ...key, id: '42', enabled: false, status: 'disabled' },
    })
    .mockResolvedValueOnce({ ok: true, data: { ...key, id: '42', status: 'pending' } })
    .mockResolvedValueOnce({ ok: false, error: { kind: 'forbidden' } });
  const service = createKeysService(request);
  expect(await service.setEnabled('42', false)).toMatchObject({
    ok: true,
    data: { id: '42', enabled: false, status: 'disabled' },
  });
  expect(request).toHaveBeenNthCalledWith(1, {
    path: '/oneaster/v1/keys/42',
    method: 'PATCH',
    body: { enabled: false },
  });
  expect(await service.setEnabled('42', true)).toEqual({
    ok: false,
    error: { kind: 'invalid-response' },
  });
  expect(await service.setEnabled('42', true)).toEqual({
    ok: false,
    error: { kind: 'forbidden' },
  });
  expect(await service.setEnabled('../admin/users', true)).toEqual({
    ok: false,
    error: { kind: 'validation' },
  });
  expect(await Reflect.apply(service.setEnabled, undefined, ['42', 'true'])).toEqual({
    ok: false,
    error: { kind: 'validation' },
  });
  expect(request).toHaveBeenCalledTimes(3);
});

test('update sends only changed partial PATCH fields and validates id and patch constraints', async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce({
      ok: true,
      data: { ...key, id: '42', name: 'Renamed', unlimited_budget: true, budget_credits: null },
    })
    .mockResolvedValueOnce({ ok: true, data: { ...key, id: '42', status: 'bad' } })
    .mockResolvedValueOnce({ ok: false, error: { kind: 'business', message: 'Below spent' } });
  const service = createKeysService(request);
  expect(
    await service.update('42', {
      name: 'Renamed',
      budgetMicro: null,
      models: ['test/model'],
      expiresAt: null,
    }),
  ).toMatchObject({
    ok: true,
    data: { id: '42', name: 'Renamed', budgetMicro: null },
  });
  expect(request).toHaveBeenNthCalledWith(1, {
    path: '/oneaster/v1/keys/42',
    method: 'PATCH',
    body: { name: 'Renamed', budget_credits: null, models: ['test/model'], expires_at: null },
  });
  expect(await service.update('42', { budgetMicro: '10000' })).toEqual({
    ok: false,
    error: { kind: 'invalid-response' },
  });
  expect(await service.update('42', { budgetMicro: '10000' })).toEqual({
    ok: false,
    error: { kind: 'business', message: 'Below spent' },
  });
  for (const invalidInput of [
    {},
    { name: '' },
    { budgetMicro: '0' },
    { models: ['a,b'] },
    { expiresAt: '2000-01-01T00:00:00Z' },
  ]) {
    expect(await service.update('42', invalidInput)).toEqual({
      ok: false,
      error: { kind: 'validation' },
    });
  }
  expect(await service.update('../bad', { name: 'Valid' })).toEqual({
    ok: false,
    error: { kind: 'validation' },
  });
  expect(request).toHaveBeenCalledTimes(3);
});
