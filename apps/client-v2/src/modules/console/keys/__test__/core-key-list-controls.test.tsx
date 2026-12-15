import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import type { AuthResult } from '../../../auth';
import type { CoreKey } from '../core-keys-contract';
import { calculateBudgetUsagePercent } from '../core-key-list';
import {
  buildUpdateKeyPatch,
  deriveVendorLabel,
  formatUsdPreview,
  microToBudgetInput,
  parseBatchModelTokens,
  resolveExpiryIso,
} from '../key-form-helpers';
import { actions, initial, key, renderPage } from '../testing/core-keys-fixture';

test('toggling a key switch sends setEnabled, blocks duplicate clicks while pending, toasts and refreshes the active page', async () => {
  const port = actions();
  const operation = Promise.withResolvers<AuthResult<CoreKey>>();
  vi.mocked(port.setEnabled).mockReturnValueOnce(operation.promise);
  vi.mocked(port.list).mockResolvedValueOnce({
    ok: true,
    data: { ...initial.data, items: [{ ...key, enabled: false, status: 'disabled' }] },
  });
  renderPage(port);
  const toggle = screen.getByRole('switch', { name: 'Disable Production' });
  expect(toggle).toHaveAttribute('aria-checked', 'true');
  fireEvent.click(toggle);
  expect(toggle).toBeDisabled();
  fireEvent.click(toggle);
  expect(port.setEnabled).toHaveBeenCalledExactlyOnceWith('42', false);
  await act(async () => {
    operation.resolve({ ok: true, data: { ...key, enabled: false, status: 'disabled' } });
    await operation.promise;
  });
  expect(await screen.findByText('API key disabled')).toBeVisible();
  await waitFor(() =>
    expect(screen.getByRole('switch', { name: 'Enable Production' })).toHaveAttribute(
      'aria-checked',
      'false',
    ),
  );
  expect(port.list).toHaveBeenCalledExactlyOnceWith({ page: 1, size: 20 });
});

test('a failed key toggle surfaces a retryable toast without refreshing and succeeds on explicit retry', async () => {
  const port = actions();
  vi.mocked(port.setEnabled)
    .mockResolvedValueOnce({ ok: false, error: { kind: 'network' } })
    .mockResolvedValueOnce({ ok: true, data: { ...key, enabled: true, status: 'active' } });
  renderPage(port, {
    ok: true,
    data: { ...initial.data, items: [{ ...key, enabled: false, status: 'disabled' }] },
  });
  fireEvent.click(screen.getByRole('switch', { name: 'Enable Production' }));
  await screen.findByRole('alert');
  expect(screen.queryByText('API key enabled')).not.toBeInTheDocument();
  expect(port.list).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('API key enabled')).toBeVisible();
  expect(port.setEnabled).toHaveBeenCalledTimes(2);
  expect(port.setEnabled).toHaveBeenLastCalledWith('42', true);
  expect(port.list).toHaveBeenCalledExactlyOnceWith({ page: 1, size: 20 });
});

test('a late toggle completion after unmount cannot show a toast or trigger a refresh', async () => {
  const port = actions();
  const operation = Promise.withResolvers<AuthResult<CoreKey>>();
  vi.mocked(port.setEnabled).mockReturnValueOnce(operation.promise);
  const view = renderPage(port);
  fireEvent.click(screen.getByRole('switch', { name: 'Disable Production' }));
  view.unmount();
  await act(async () => {
    operation.resolve({ ok: true, data: { ...key, enabled: false, status: 'disabled' } });
    await operation.promise;
  });
  expect(screen.queryByText('API key disabled')).not.toBeInTheDocument();
  expect(port.list).not.toHaveBeenCalled();
});

test('clearing an active search resets the draft and reloads the unfiltered first page', async () => {
  const port = actions();
  renderPage(port);
  const search = screen.getByRole('searchbox');
  fireEvent.change(search, { target: { value: 'Prod' } });
  fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }));
  await waitFor(() =>
    expect(port.list).toHaveBeenNthCalledWith(1, { page: 1, size: 20, search: 'Prod' }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
  expect(search).toHaveValue('');
  await waitFor(() => expect(port.list).toHaveBeenNthCalledWith(2, { page: 1, size: 20 }));
});

test('calculateBudgetUsagePercent handles unlimited, zero, fractional, large BigInt and capped totals', () => {
  expect(calculateBudgetUsagePercent('500', null)).toBeNull();
  expect(calculateBudgetUsagePercent('500', '0')).toBe(100);
  expect(calculateBudgetUsagePercent('0', '1000000')).toBe(0);
  expect(calculateBudgetUsagePercent('250000', '1000000')).toBe(25);
  expect(calculateBudgetUsagePercent('1500000', '1000000')).toBe(100);
  expect(calculateBudgetUsagePercent('4500000000000000', '9000000000000000')).toBe(50);
});

test('editing an existing key submits only changed fields, shows spent meter, toasts and refreshes', async () => {
  const port = actions();
  vi.mocked(port.list).mockResolvedValueOnce({
    ok: true,
    data: { ...initial.data, items: [{ ...key, name: 'Production v2', budgetMicro: null }] },
  });
  renderPage(port);
  fireEvent.click(screen.getByRole('button', { name: 'Edit Production' }));
  const dialog = await screen.findByRole('dialog', { name: 'Edit API key' });
  expect(within(dialog).getByLabelText('Key name')).toHaveValue('Production');
  expect(within(dialog).getByLabelText('Total budget (CREDITS)')).toHaveValue('100');
  expect(within(dialog).getByText(/Spent 0\.0001/)).toBeVisible();
  fireEvent.change(within(dialog).getByLabelText('Key name'), {
    target: { value: 'Production v2' },
  });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Unlimited' }));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));
  expect(await screen.findByText('API key updated')).toBeVisible();
  expect(port.update).toHaveBeenCalledExactlyOnceWith('42', {
    name: 'Production v2',
    budgetMicro: null,
  });
  expect(port.list).toHaveBeenCalledExactlyOnceWith({ page: 1, size: 20 });
});

test('key form helpers compute expiry, USD preview, vendor labels, batch paste tokens and minimal patches', () => {
  const now = Date.parse('2026-11-24T00:00:00Z');
  expect(
    resolveExpiryIso({
      preset: 'never',
      customLocal: '',
      existingIso: '2027-01-01T00:00:00Z',
      now,
    }),
  ).toBeNull();
  expect(
    resolveExpiryIso({ preset: 'keep', customLocal: '', existingIso: '2027-01-01T00:00:00Z', now }),
  ).toBe('2027-01-01T00:00:00Z');
  expect(resolveExpiryIso({ preset: '7d', customLocal: '', existingIso: null, now })).toBe(
    '2026-12-01T00:00:00.000Z',
  );
  expect(
    resolveExpiryIso({ preset: 'custom', customLocal: '', existingIso: null, now }),
  ).toBeUndefined();
  expect(formatUsdPreview('100', 'en')).toBe('$1.00');
  expect(formatUsdPreview('10000', 'en')).toBe('$100.00');
  expect(formatUsdPreview('0', 'en')).toBeNull();
  expect(microToBudgetInput('1000000')).toBe('100');
  expect(microToBudgetInput('12345')).toBe('1.2345');
  expect(microToBudgetInput(null)).toBe('');
  expect(deriveVendorLabel({ id: 'anthropic/claude-sonnet-4', available: true })).toBe('Anthropic');
  expect(deriveVendorLabel({ id: 'solo-model', available: true })).toBe('Other');
  expect(
    parseBatchModelTokens('a/1, b/2\na/1 c/3', [
      { id: 'a/1', available: true },
      { id: 'b/2', available: false },
    ]),
  ).toEqual({ tokens: ['a/1', 'b/2', 'c/3'], matched: ['a/1'], unmatched: ['b/2', 'c/3'] });
  expect(
    buildUpdateKeyPatch(key, {
      name: key.name,
      budgetMicro: key.budgetMicro,
      models: key.models,
      expiresAt: key.expiresAt,
      keepExpiry: true,
    }),
  ).toBeNull();
});

test('create dialog omits subtitle description and renders validation errors inline under each invalid field', async () => {
  const port = actions();
  renderPage(port);
  fireEvent.click(screen.getByRole('button', { name: 'Create API key' }));
  const dialog = await screen.findByRole('dialog', { name: 'Create an API key' });
  expect(
    within(dialog).queryByText(
      'Name your key, then set a budget, model access or expiry if needed.',
    ),
  ).not.toBeInTheDocument();
  expect(within(dialog).queryByText('0 / 50')).not.toBeInTheDocument();
  const initialNameInput = within(dialog).getByLabelText('Key name');
  fireEvent.change(initialNameInput, { target: { value: 'a'.repeat(40) } });
  expect(within(dialog).getByText('40 / 50')).toBeVisible();
  fireEvent.change(initialNameInput, { target: { value: '' } });
  expect(within(dialog).queryByText('0 / 50')).not.toBeInTheDocument();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Custom' }));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Specific models' }));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Create API key' }));
  const nameInput = within(dialog).getByLabelText('Key name');
  const expiryInput = within(dialog).getByLabelText('Expires at (optional)');
  expect(nameInput).toHaveAttribute('aria-describedby', 'core-key-name-error');
  expect(dialog.querySelector('#core-key-name-error')).toHaveTextContent('Enter a key name.');
  expect(expiryInput).toHaveAttribute('aria-describedby', 'core-key-expiry-error');
  expect(dialog.querySelector('#core-key-expiry-error')).toHaveTextContent(
    'Choose a future date and time.',
  );
  expect(dialog.querySelector('#core-key-models-error')).toHaveTextContent(
    'Select at least 1 model, or switch to All models.',
  );
  fireEvent.change(nameInput, { target: { value: 'My key' } });
  expect(dialog.querySelector('#core-key-name-error')).not.toBeInTheDocument();
  expect(dialog.querySelector('#core-key-expiry-error')).toBeVisible();
  expect(dialog.querySelector('#core-key-models-error')).toBeVisible();
  expect(port.create).not.toHaveBeenCalled();
});
