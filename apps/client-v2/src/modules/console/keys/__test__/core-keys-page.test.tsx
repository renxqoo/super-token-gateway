import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import type { KeysPageData, CreatedCoreKey } from '../index';
import {
  actions,
  created,
  initial,
  key,
  openCreate,
  renderPage,
  selectModels,
  Scope,
} from '../testing/core-keys-fixture';
import { CoreCreateKeyDialog } from '../core-create-key-dialog';
import { useKeysQuery } from '../query';
import { KeysQueryTestProvider, keysSnapshot } from '../testing/core-keys-fixture';
import type { AuthResult } from '../../../auth';

test('live keys use four-decimal credit display and render expiration, model allowlist and all five backend states', () => {
  const states = ['active', 'disabled', 'expired', 'revoked', 'exhausted'] as const;
  renderPage(actions(), {
    ok: true,
    data: {
      items: states.map((status, index) => ({
        ...key,
        id: String(index + 1),
        name: status,
        enabled: status === 'active',
        status,
      })),
      total: '5',
      page: 1,
      size: 20,
    },
  });
  for (const amount of ['0.0001', '100.0000']) expect(screen.getAllByText(amount)).toHaveLength(5);
  expect(screen.queryByRole('columnheader', { name: 'Reserved' })).not.toBeInTheDocument();
  expect(within(screen.getByRole('table')).getByText('Disabled')).toBeVisible();
  expect(within(screen.getByRole('table')).getByText('Expired')).toBeVisible();
  expect(within(screen.getByRole('table')).getByText('Budget exhausted')).toBeVisible();
  expect(screen.queryByText('Not used yet')).not.toBeInTheDocument();
  expect(screen.queryByRole('columnheader', { name: 'Last used' })).not.toBeInTheDocument();
  expect(screen.getAllByText('test/model')).toHaveLength(5);
  expect(screen.getByRole('switch', { name: 'Disable active' })).toBeEnabled();
  expect(screen.getByRole('switch', { name: 'Enable disabled' })).toBeEnabled();
  expect(screen.getByRole('switch', { name: 'Enable expired' })).toBeDisabled();
  expect(screen.getByRole('switch', { name: 'Enable exhausted' })).toBeDisabled();
  expect(screen.getByRole('switch', { name: 'Enable revoked' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Revoke revoked' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Revoke expired' })).toBeEnabled();
});

test('key pagination asks the server for a page and applied search resets page one', async () => {
  const port = actions();
  vi.mocked(port.list).mockResolvedValueOnce({
    ok: true,
    data: { ...initial.data, items: [{ ...key, id: '99', name: 'Page two' }], page: 2 },
  });
  renderPage(port);
  fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
  await screen.findByText('Page two');
  expect(port.list).toHaveBeenNthCalledWith(1, { page: 2, size: 20 });
  expect(screen.queryByText('Production')).not.toBeInTheDocument();
  expect(screen.queryByLabelText('Filter by exact model ID')).not.toBeInTheDocument();
  expect(screen.queryByRole('combobox', { name: 'Filter by key status' })).not.toBeInTheDocument();
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: ' Project ' } });
  fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }));
  await waitFor(() =>
    expect(port.list).toHaveBeenNthCalledWith(2, {
      page: 1,
      size: 20,
      search: 'Project',
    }),
  );
});

test('a failed list never displays demo data and a retry loads the server resource', async () => {
  const port = actions();
  renderPage(port, { ok: false, error: { kind: 'network' } });
  expect(screen.getByRole('alert')).toBeVisible();
  expect(screen.queryByText('Production')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await screen.findByText('Production');
  expect(port.list).toHaveBeenCalledExactlyOnceWith({ page: 1, size: 20 });
});

test('creation validates the name limit and allows an empty all-model selection', async () => {
  const port = actions();
  renderPage(port);
  const dialog = await openCreate();
  fireEvent.change(within(dialog).getByLabelText('Key name'), {
    target: { value: '🌟'.repeat(21) },
  });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Create API key' }));
  expect(within(dialog).getByRole('alert')).toBeVisible();
  fireEvent.change(within(dialog).getByLabelText('Key name'), { target: { value: 'Valid' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'All models' }));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Create API key' }));
  expect(port.create).toHaveBeenCalledWith(expect.objectContaining({ models: [] }));
});

test('creation is asynchronous, rejects duplicate submissions and displays the full live secret only once', async () => {
  const port = actions();
  const operation = Promise.withResolvers<AuthResult<CreatedCoreKey>>();
  vi.mocked(port.create).mockReturnValue(operation.promise);
  renderPage(port);
  const dialog = await openCreate();
  fireEvent.change(within(dialog).getByLabelText('Total budget (CREDITS)'), {
    target: { value: '0.0001' },
  });
  const form = dialog.querySelector('form');
  if (!form) throw new Error('Expected creation form');
  fireEvent.submit(form);
  fireEvent.submit(form);
  expect(port.create).toHaveBeenCalledExactlyOnceWith({
    name: 'New project',
    budgetMicro: '1',
    models: ['test/model', 'other/model'],
  });
  expect(within(dialog).getByRole('button', { name: 'Creating…' })).toBeDisabled();
  expect(screen.queryByText('oak_private_real_credential_123456789')).not.toBeInTheDocument();
  await act(async () => {
    operation.resolve(created);
    await operation.promise;
  });
  const secret = await screen.findByRole('dialog', { name: 'Your new key is ready' });
  expect(within(secret).getByText('oak_private_real_credential_123456789')).toBeVisible();
  expect(
    screen.queryByText('This is a sample credential. It cannot authenticate real API requests.'),
  ).not.toBeInTheDocument();
  fireEvent.click(within(secret).getByRole('button', { name: "I've saved my key" }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(screen.queryByText('oak_private_real_credential_123456789')).not.toBeInTheDocument();
  expect(port.list).toHaveBeenCalledExactlyOnceWith({ page: 1, size: 20 });
});

test('creation failures retain entered fields and never display an invented secret', async () => {
  const port = actions();
  vi.mocked(port.create).mockRejectedValue(new Error('Unavailable'));
  renderPage(port);
  const dialog = await openCreate();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Create API key' }));
  await screen.findByRole('alert');
  expect(within(dialog).getByLabelText('Key name')).toHaveValue('New project');
  expect(within(dialog).getByRole('button', { name: 'Create API key' })).toBeEnabled();
  expect(screen.queryByRole('dialog', { name: 'Your new key is ready' })).not.toBeInTheDocument();
  expect(port.create).toHaveBeenCalledOnce();
});

test.each(['cancel', 'escape', 'unmount'])(
  'late key creation after %s cannot expose its one time secret or update the removed resource',
  async (method) => {
    const port = actions();
    const operation = Promise.withResolvers<AuthResult<CreatedCoreKey>>();
    vi.mocked(port.create).mockReturnValue(operation.promise);
    const view = renderPage(port);
    const dialog = await openCreate();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create API key' }));
    if (method === 'cancel')
      fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    else if (method === 'escape') fireEvent.keyDown(document, { key: 'Escape' });
    else view.unmount();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await act(async () => {
      operation.resolve(created);
      await operation.promise;
    });
    expect(screen.queryByText('oak_private_real_credential_123456789')).not.toBeInTheDocument();
    expect(port.list).not.toHaveBeenCalled();
  },
);

test('a removed creation dialog never invokes its completion callback', async () => {
  const port = actions();
  const operation = Promise.withResolvers<AuthResult<CreatedCoreKey>>();
  vi.mocked(port.create).mockReturnValue(operation.promise);
  const completed = vi.fn();
  const view = render(
    <Scope port={port}>
      <CoreCreateKeyDialog actions={port} onClose={() => {}} onCreated={completed} />
    </Scope>,
  );
  fireEvent.change(screen.getByLabelText('Key name'), { target: { value: 'Project' } });
  await selectModels(await screen.findByRole('dialog'), ['test/model']);
  fireEvent.click(screen.getByRole('button', { name: 'Create API key' }));
  view.unmount();
  await act(async () => {
    operation.resolve(created);
    await operation.promise;
  });
  expect(completed).not.toHaveBeenCalled();
});

test('failed revocation remains visibly failed, blocks duplicate clicks while pending and succeeds only after an acknowledgement', async () => {
  const port = actions();
  const operation = Promise.withResolvers<AuthResult<null>>();
  vi.mocked(port.revoke)
    .mockReturnValueOnce(operation.promise)
    .mockResolvedValueOnce({ ok: true, data: null });
  vi.mocked(port.list).mockResolvedValue({
    ok: true,
    data: { ...initial.data, items: [{ ...key, status: 'revoked' }] },
  });
  renderPage(port);
  fireEvent.click(screen.getByRole('button', { name: 'Revoke Production' }));
  const dialog = await screen.findByRole('dialog', { name: 'Revoke API key?' });
  expect(within(dialog).getByText(/permanently revoked/)).toBeVisible();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Revoke key' }));
  expect(within(dialog).getByRole('button', { name: 'Revoking…' })).toBeDisabled();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Revoking…' }));
  expect(port.revoke).toHaveBeenCalledExactlyOnceWith('42');
  await act(async () => {
    operation.resolve({ ok: false, error: { kind: 'forbidden' } });
    await operation.promise;
  });
  await screen.findByRole('alert');
  expect(screen.queryByText('API key revoked')).not.toBeInTheDocument();
  expect(port.list).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Revoke key' }));
  await screen.findByText('API key revoked');
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Revoke Production' })).toBeDisabled(),
  );
  expect(port.revoke).toHaveBeenCalledTimes(2);
});

test('an older list completion cannot replace newer search results and an unmounted list ignores late data', async () => {
  const port = actions();
  const first = Promise.withResolvers<AuthResult<KeysPageData>>();
  const second = Promise.withResolvers<AuthResult<KeysPageData>>();
  vi.mocked(port.list).mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  const seed = keysSnapshot(initial);
  const view = renderHook(({ search }) => useKeysQuery({ search }, seed), {
    initialProps: { search: '' },
    wrapper: ({ children }) => (
      <KeysQueryTestProvider port={port}>{children}</KeysQueryTestProvider>
    ),
  });
  view.rerender({ search: 'old' });
  await waitFor(() => expect(port.list).toHaveBeenCalledOnce());
  view.rerender({ search: 'new' });
  await waitFor(() => expect(port.list).toHaveBeenCalledTimes(2));
  const newest = {
    ok: true as const,
    data: { ...initial.data, items: [{ ...key, name: 'Newest' }] },
  };
  await act(async () => {
    second.resolve(newest);
    await second.promise;
  });
  await waitFor(() => expect(view.result.current.data).toEqual(newest.data));
  await act(async () => {
    first.resolve(initial);
    await first.promise;
  });
  expect(view.result.current.data).toEqual(newest.data);
  const third = Promise.withResolvers<AuthResult<KeysPageData>>();
  vi.mocked(port.list).mockReturnValue(third.promise);
  act(() => {
    view.rerender({ search: 'third' });
  });
  view.unmount();
  await act(async () => {
    third.resolve(initial);
    await third.promise;
  });
  expect(view.result.current.data).toBeUndefined();
});

test.each(['cancel', 'escape', 'unmount'])(
  'late revocation after %s cannot display success or refresh a removed resource',
  async (method) => {
    const port = actions();
    const operation = Promise.withResolvers<AuthResult<null>>();
    vi.mocked(port.revoke).mockReturnValue(operation.promise);
    const view = renderPage(port);
    fireEvent.click(screen.getByRole('button', { name: 'Revoke Production' }));
    const dialog = await screen.findByRole('dialog', { name: 'Revoke API key?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Revoke key' }));
    if (method === 'cancel')
      fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    else if (method === 'escape') fireEvent.keyDown(document, { key: 'Escape' });
    else view.unmount();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await act(async () => {
      operation.resolve({ ok: true, data: null });
      await operation.promise;
    });
    expect(screen.queryByText('API key revoked')).not.toBeInTheDocument();
    expect(port.list).not.toHaveBeenCalled();
  },
);

test('a thrown revocation error shows feedback and only an explicit retry resubmits', async () => {
  const port = actions();
  vi.mocked(port.revoke)
    .mockRejectedValueOnce(new Error('Connection lost'))
    .mockResolvedValueOnce({ ok: true, data: null });
  renderPage(port);
  fireEvent.click(screen.getByRole('button', { name: 'Revoke Production' }));
  const dialog = await screen.findByRole('dialog', { name: 'Revoke API key?' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Revoke key' }));
  await screen.findByRole('alert');
  expect(port.revoke).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await screen.findByText('API key revoked');
  expect(port.revoke).toHaveBeenCalledTimes(2);
});

test('an empty live key list refreshes from the server without adding a sample key', async () => {
  const port = actions();
  renderPage(port, { ok: true, data: { items: [], total: '0', page: 1, size: 20 } });
  expect(screen.getByRole('cell', { name: 'No keys found' })).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Next page' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  await screen.findByText('Production');
  expect(port.list).toHaveBeenCalledExactlyOnceWith({ page: 1, size: 20 });
});

test('optional expiry is converted to an absolute time while rejected creation can be retried explicitly', async () => {
  const port = actions();
  vi.mocked(port.create)
    .mockResolvedValueOnce({ ok: false, error: { kind: 'business', message: 'Model unavailable' } })
    .mockResolvedValueOnce(created);
  renderPage(port);
  const dialog = await openCreate();
  const local = new Date(Date.now() + 86400000).toISOString().slice(0, 16);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Custom' }));
  fireEvent.change(within(dialog).getByLabelText('Expires at (optional)'), {
    target: { value: local },
  });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Create API key' }));
  await screen.findByText('Model unavailable');
  expect(port.create).toHaveBeenCalledWith({
    name: 'New project',
    budgetMicro: '1000000',
    models: ['test/model', 'other/model'],
    expiresAt: new Date(local).toISOString(),
  });
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await screen.findByRole('dialog', { name: 'Your new key is ready' });
  expect(port.create).toHaveBeenCalledTimes(2);
});

test('an invalid optional expiry never reaches key creation', async () => {
  const port = actions();
  renderPage(port);
  const dialog = await openCreate();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Custom' }));
  fireEvent.change(within(dialog).getByLabelText('Expires at (optional)'), {
    target: { value: '2000-01-01T12:00' },
  });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Create API key' }));
  expect(within(dialog).getByRole('alert')).toBeVisible();
  expect(port.create).not.toHaveBeenCalled();
});

test('a failed key refresh shows an error and retains the still authorized list', async () => {
  const port = actions();
  vi.mocked(port.list).mockRejectedValue(new Error('Connection lost'));
  renderPage(port);
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  await screen.findByRole('alert');
  expect(screen.getByText('Production')).toBeVisible();
});

test('unrestricted keys show all models, unlimited budget and never-expires labels cleanly', () => {
  renderPage(actions(), {
    ok: true,
    data: {
      ...initial.data,
      items: [{ ...key, models: [], expiresAt: null, budgetMicro: null, reservedMicro: null }],
    },
  });
  const row = screen.getByRole('row', { name: /Production/ });
  expect(within(row).getByText('sk-abCD**********wXYZ')).toBeVisible();
  expect(within(row).getByText('All models')).toBeVisible();
  expect(within(row).getByText('Unlimited')).toBeVisible();
  expect(within(row).getByText('Never expires')).toBeVisible();
  expect(within(row).queryByRole('button', { name: /All models/ })).not.toBeInTheDocument();
});
