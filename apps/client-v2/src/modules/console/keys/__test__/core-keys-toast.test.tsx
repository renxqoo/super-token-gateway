import { fireEvent, screen, within } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { actions, openCreate, renderPage } from '../testing/core-keys-fixture';

test('field errors remain below their fields while submission failures appear only in a toast', async () => {
  const api = actions();
  vi.mocked(api.create).mockResolvedValue({ ok: false, error: { kind: 'network' } });
  renderPage(api);
  const dialog = await openCreate();
  const name = within(dialog).getByLabelText('Key name');
  fireEvent.change(name, { target: { value: '' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Create API key' }));
  expect(within(dialog).getByRole('alert')).toBeVisible();
  expect(document.querySelector('[data-slot="toast"]')).toBeNull();
  expect(api.create).not.toHaveBeenCalled();
  fireEvent.change(name, { target: { value: 'Project' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Create API key' }));
  const error = await screen.findByRole('alert', { name: /Unable to connect/ });
  expect(error).toHaveAttribute('data-slot', 'toast');
  expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument();
  expect(name).toHaveValue('Project');
});
