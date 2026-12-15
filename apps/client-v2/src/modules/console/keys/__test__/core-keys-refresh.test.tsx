import { fireEvent, screen, within } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { actions, key, renderPage } from '../testing/core-keys-fixture';

test('revoking the only key refreshes the active last page and returns to page one instead of leaving an empty page', async () => {
  const port = actions();
  vi.mocked(port.list).mockImplementation(({ page = 1, size = 20 }) =>
    Promise.resolve({
      ok: true,
      data: {
        items: page === 1 ? [{ ...key, id: '1', name: 'Remaining key' }] : [],
        total: '20',
        page,
        size,
      },
    }),
  );
  renderPage(port, { ok: true, data: { items: [key], total: '21', page: 2, size: 20 } });
  fireEvent.click(screen.getByRole('button', { name: 'Revoke Production' }));
  const dialog = await screen.findByRole('dialog');
  fireEvent.click(within(dialog).getByRole('button', { name: /^Revoke key$/ }));
  await screen.findByText('Remaining key');
  expect(port.revoke).toHaveBeenCalledExactlyOnceWith('42');
  expect(port.list).toHaveBeenCalledTimes(2);
  expect(port.list).toHaveBeenCalledWith({ page: 2, size: 20 });
  expect(port.list).toHaveBeenCalledWith({ page: 1, size: 20 });
});

test('explicit paging refreshes a previously fresh page after another actor changes the key list', async () => {
  const port = actions();
  vi.mocked(port.list)
    .mockResolvedValueOnce({
      ok: true,
      data: { items: [{ ...key, name: 'Page two' }], total: '21', page: 2, size: 20 },
    })
    .mockResolvedValueOnce({
      ok: true,
      data: { items: [{ ...key, name: 'New server key' }], total: '22', page: 1, size: 20 },
    });
  renderPage(port);
  fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
  await screen.findByText('Page two');
  fireEvent.click(screen.getByRole('button', { name: 'Previous page' }));
  await screen.findByText('New server key');
  expect(port.list).toHaveBeenNthCalledWith(1, { page: 2, size: 20 });
  expect(port.list).toHaveBeenNthCalledWith(2, { page: 1, size: 20 });
});
