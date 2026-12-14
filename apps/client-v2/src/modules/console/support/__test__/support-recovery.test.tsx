import { bootstrapInitial, detailInitial, reads } from '../testing/support-fixture';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { SupportDetailPage } from '../index';
import { accountSessionStorageScope } from '../../../../lib/account-session-storage';
import {
  actions,
  attachmentId,
  bootstrap,
  conversation,
  key,
  mutation,
  owner,
  Scope,
  ticketId,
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
beforeEach(() => sessionStorage.clear());
test.each(['network', 'timeout', 'invalid-response'] as const)(
  'a forbidden refresh followed by %s cannot restore previously authorized private content',
  async (kind) => {
    const port = actions();
    const remote = reads();
    vi.mocked(remote.read)
      .mockResolvedValueOnce({ ok: false, error: { kind: 'forbidden' } })
      .mockResolvedValue({ ok: false, error: { kind } });
    render(
      <Scope>
        <SupportDetailPage
          bootstrap={bootstrapInitial({ ok: true, data: { ...bootstrap, canManage: true } })}
          initial={detailInitial({ ok: true, data: conversation }, 'admin')}
          actions={port}
          id={ticketId}
          mode="admin"
        />
      </Scope>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await screen.findByRole('alert');
    expect(screen.queryByText(ticket.title)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await screen.findByText(/Support could not be reached/);
    expect(screen.queryByText(ticket.title)).toBeNull();
    expect(screen.queryByText(conversation.messages.items[0].content)).toBeNull();
    expect(screen.queryByRole('combobox', { name: 'Change status' })).toBeNull();
  },
);
test.each([
  { content: 'Already submitted before closing.', attachment_ids: [] },
  { content: '原操作 🖼️', attachment_ids: [attachmentId] },
])('a closed ticket replays only the saved reply with input $content', async (input) => {
  const port = actions();
  const remote = reads();
  const intent = {
    key,
    input,
  };
  sessionStorage.setItem(
    `${accountSessionStorageScope(owner)}support:user:${ticketId}`,
    JSON.stringify(intent),
  );
  vi.mocked(port.reply).mockResolvedValue({ ok: true, data: { ...mutation, reused: true } });
  vi.mocked(remote.read).mockResolvedValue({
    ok: true,
    data: { ...conversation, ticket: { ...ticket, status: 'closed', version: 8 } },
  });
  render(
    <Scope>
      <SupportDetailPage
        bootstrap={bootstrapInitial({ ok: true, data: bootstrap })}
        initial={detailInitial({
          ok: true,
          data: { ...conversation, ticket: { ...ticket, status: 'closed', version: 8 } },
        })}
        actions={port}
        id={ticketId}
      />
    </Scope>,
  );
  const retry = await screen.findByRole('button', { name: 'Retry original submission' });
  expect(retry).toBeEnabled();
  fireEvent.click(retry);
  await waitFor(() => expect(port.reply).toHaveBeenCalledWith(ticketId, intent));
  expect(port.status).not.toHaveBeenCalled();
  await screen.findByText('Reply sent.');
  expect(screen.getByRole('button', { name: 'Send reply' })).toBeDisabled();
});

test('an unknown status command outcome refreshes authoritative state once without replaying the mutation', async () => {
  const port = actions();
  const remote = reads();
  vi.mocked(port.status).mockResolvedValue({ ok: false, error: { kind: 'network' } });
  remote.read.mockResolvedValue({
    ok: true,
    data: { ...conversation, ticket: { ...ticket, status: 'closed', version: 5 } },
  });
  render(
    <Scope>
      <SupportDetailPage
        bootstrap={bootstrapInitial({ ok: true, data: bootstrap })}
        initial={detailInitial({ ok: true, data: conversation })}
        actions={port}
        id={ticketId}
      />
    </Scope>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Close ticket' }));
  fireEvent.click(
    within(screen.getByRole('dialog', { name: 'Close ticket' })).getByRole('button', {
      name: 'Close ticket',
    }),
  );
  await waitFor(() => expect(remote.read).toHaveBeenCalledExactlyOnceWith(ticketId, 1));
  expect(port.status).toHaveBeenCalledExactlyOnceWith(ticketId, { status: 'closed', version: 4 });
  expect(await screen.findByRole('button', { name: 'Reopen ticket' })).toBeEnabled();
  expect(screen.getByRole('button', { name: 'Send reply' })).toBeDisabled();
});
