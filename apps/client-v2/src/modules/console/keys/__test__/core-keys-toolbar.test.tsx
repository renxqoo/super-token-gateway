import { fireEvent, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { actions, initial, key, renderPage } from '../testing/core-keys-fixture';

test('clicking a key page number requests that page directly', async () => {
  const port = actions();
  vi.mocked(port.list).mockResolvedValue({
    ok: true,
    data: { ...initial.data, page: 3, items: [{ ...key, name: 'Last page key' }] },
  });
  renderPage(port);
  fireEvent.click(screen.getByRole('button', { name: '3 / 3' }));
  await screen.findByText('Last page key');
  expect(port.list).toHaveBeenCalledExactlyOnceWith({ page: 3, size: 20 });
});

test('expired and exhausted keys can be isolated on the current page without changing the server search', () => {
  const port = actions();
  renderPage(port, {
    ok: true,
    data: {
      ...initial.data,
      items: [
        key,
        { ...key, id: '43', name: 'Former project', status: 'expired' },
        { ...key, id: '44', name: 'Capped project', status: 'exhausted' },
      ],
    },
  });
  fireEvent.click(screen.getByRole('button', { name: /Expired/ }));
  expect(screen.getByText('Former project')).toBeVisible();
  expect(screen.queryByText('Capped project')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /Budget exhausted/ }));
  expect(screen.getByText('Capped project')).toBeVisible();
  expect(screen.queryByText('Former project')).not.toBeInTheDocument();
  expect(port.list).not.toHaveBeenCalled();
});

test.each(['20', '1'])(
  'users can return from an empty second page when the key count falls to %s',
  async (total) => {
    const port = actions();
    vi.mocked(port.list).mockResolvedValue({ ok: true, data: { ...initial.data, total } });
    renderPage(port, { ok: true, data: { page: 2, size: 20, total, items: [] } });
    expect(screen.getByRole('cell', { name: 'No keys found' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Previous page' }));
    expect(await screen.findByText('Production')).toBeVisible();
    expect(port.list).toHaveBeenCalledWith({ page: 1, size: 20 });
  },
);

test('key details keep exact spent credits and separate unknown usage from zero', async () => {
  renderPage(actions());
  fireEvent.click(screen.getByRole('button', { name: 'Details · Production' }));
  const dialog = await screen.findByRole('dialog');
  expect(dialog).toHaveTextContent('0.0001');
  expect(dialog).toHaveTextContent('Last used-');
  expect(dialog).toHaveTextContent('Rate limit-');
});
