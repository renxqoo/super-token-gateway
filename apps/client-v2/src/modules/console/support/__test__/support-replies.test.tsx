import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SupportListPage } from '../index';

import {
  bootstrapInitial,
  listInitial,
  reads,
  actions,
  mutation,
  bootstrap,
  conversation,
  owner,
  Scope,
  ticket,
} from '../testing/support-fixture';

afterEach(() => vi.unstubAllGlobals());

vi.mock('../../account', () => ({
  useConsoleAccount: () => owner,
  useConsoleErrorRecovery: () => {},
}));
vi.mock('../../../../lib/navigation', () => ({
  Link: (props: React.ComponentProps<'a'>) => <a {...props} />,
}));
beforeEach(() => {
  sessionStorage.clear();
  window.history.replaceState(null, '', '/console/support');
});
const input = async () => {
  await waitFor(() => expect(document.querySelector('textarea')).toBeEnabled());
  const control = document.querySelector('textarea');
  if (!control) throw new Error('Missing reply input');
  return control;
};
const select = async (name: string) => {
  const back = screen.queryByRole('link', { name: 'Back to tickets' });
  if (back) fireEvent.click(back);
  const link = await screen.findByRole('link', { name });
  fireEvent.click(link);
  expect(await screen.findByRole('heading', { name })).toBeVisible();
};
async function displayQueue() {
  const remote = reads();
  const port = actions();
  const second = { ...ticket, id: '00000000-0000-4000-8000-000000000009', title: 'Second ticket' };
  const list = { items: [ticket, second], total: 2, page: 1, size: 20 };
  remote.list.mockResolvedValue({ ok: true, data: list });
  remote.read.mockImplementation((id: string) =>
    Promise.resolve({
      ok: true,
      data: { ...conversation, ticket: id === second.id ? second : ticket },
    }),
  );
  render(
    <Scope>
      <SupportListPage
        bootstrap={bootstrapInitial({ ok: true, data: bootstrap })}
        initial={listInitial({ ok: true, data: list })}
        actions={port}
      />
    </Scope>,
  );
  await select(ticket.title);
  return { port, second };
}
test('Switching ticket should not silently discard unsent text', async () => {
  const { port, second } = await displayQueue();
  const draft = 'Keep this draft before I send anything.';
  const text = await input();
  fireEvent.change(text, { target: { value: draft } });
  expect(text).toHaveValue(draft);
  await select(second.title);
  expect(await input()).toHaveValue('');
  await select(ticket.title);
  const back = await input();
  expect(port.reply).not.toHaveBeenCalled();

  expect(back).toHaveValue(draft);
});

test.each([false, true])(
  'reply sent while viewing another ticket does not reappear for retry (returned before completion %s)',
  async (early) => {
    const { port, second } = await displayQueue();
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof port.reply>>>();
    vi.mocked(port.reply).mockReturnValueOnce(pending.promise);
    fireEvent.change(await input(), { target: { value: 'Resolved on the first ticket' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send reply' }));
    await waitFor(() => expect(port.reply).toHaveBeenCalledOnce());
    await select(second.title);
    fireEvent.change(await input(), { target: { value: 'Keep this other reply' } });
    if (early) {
      await select(ticket.title);
      await waitFor(() => expect(document.querySelector('textarea')).toBeInTheDocument());
    }
    await act(async () => {
      pending.resolve({ ok: true, data: mutation });
      await pending.promise;
    });
    if (!early) await select(ticket.title);
    expect(await input()).toHaveValue('');
    expect(port.reply).toHaveBeenCalledOnce();
    await select(second.title);
    expect(await input()).toHaveValue('Keep this other reply');
  },
);

test('a delayed timeout after switching tickets only permits retrying the original reply', async () => {
  const { port, second } = await displayQueue();
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof port.reply>>>();
  const reply = vi.mocked(port.reply);
  reply.mockReturnValueOnce(pending.promise);
  fireEvent.change(await input(), { target: { value: 'Pending while the connection is lost' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send reply' }));
  await waitFor(() => expect(reply).toHaveBeenCalledOnce());
  const [[, intent]] = reply.mock.calls;
  await select(second.title);
  await input();
  await select(ticket.title);
  await waitFor(() => expect(document.querySelector('textarea')).toBeDisabled());
  expect(screen.queryByRole('button', { name: 'Retry original submission' })).toBeNull();
  await act(async () => {
    pending.resolve({ ok: false, error: { kind: 'timeout' } });
    await pending.promise;
  });
  const retry = await screen.findByRole('button', { name: 'Retry original submission' });
  expect(retry).toBeEnabled();
  fireEvent.click(retry);
  expect(await input()).toHaveValue('');
  expect(reply).toHaveBeenCalledTimes(2);
  expect(reply).toHaveBeenLastCalledWith(ticket.id, intent);
});
