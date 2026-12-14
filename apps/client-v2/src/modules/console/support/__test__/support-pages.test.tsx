import { bootstrapInitial, detailInitial, listInitial, reads } from '../testing/support-fixture';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { SupportNewPage, SupportDetailPage, SupportListPage } from '../index';
import { accountSessionStorageScope } from '../../../../lib/account-session-storage';
import {
  actions,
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
beforeEach(() => {
  sessionStorage.clear();
  window.history.replaceState(null, '', '/console/support/new');
});
async function fillCreate() {
  await waitFor(() => expect(screen.getByRole('button', { name: 'Submit ticket' })).toBeEnabled());
  fireEvent.change(screen.getByLabelText('Subject'), { target: { value: 'A billing question' } });
  fireEvent.change(screen.getByLabelText('Description'), {
    target: { value: 'Please check this support question for me.' },
  });
}

test('disabled capabilities render no create form and no submitting controls', () => {
  render(
    <Scope>
      <SupportNewPage
        bootstrap={bootstrapInitial({
          ok: true,
          data: { canManage: false, capabilities: { enabled: false } },
        })}
        actions={actions()}
      />
    </Scope>,
  );
  expect(screen.getByRole('status')).toHaveTextContent('temporarily unavailable');
  expect(screen.queryByRole('form')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Submit ticket' })).toBeNull();
});
test('an ambiguous creation freezes its body and retry reuses exactly the same operation', async () => {
  const port = actions();
  reads();
  vi.mocked(port.create)
    .mockResolvedValueOnce({ ok: false, error: { kind: 'network' } })
    .mockResolvedValueOnce({ ok: true, data: { ...mutation, reused: true } });
  render(
    <Scope>
      <SupportNewPage bootstrap={bootstrapInitial({ ok: true, data: bootstrap })} actions={port} />
    </Scope>,
  );
  await fillCreate();
  fireEvent.click(screen.getByRole('button', { name: 'Submit ticket' }));
  await screen.findByRole('button', { name: 'Retry original submission' });
  expect(screen.getByLabelText('Description')).toBeDisabled();
  const [[saved]] = vi.mocked(port.create).mock.calls;
  expect(sessionStorage.getItem(`${accountSessionStorageScope(owner)}support:user:new`)).toContain(
    saved.key,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Retry original submission' }));
  await waitFor(() => expect(window.location.pathname).toBe(`/console/support/${ticketId}`));
  expect(vi.mocked(port.create).mock.calls[1][0]).toEqual(saved);
  expect(sessionStorage.getItem(`${accountSessionStorageScope(owner)}support:user:new`)).toBeNull();
});
test('a page remount restores the original submission while another account draft stays isolated', async () => {
  const stored = {
    key,
    input: {
      type: 'other',
      title: 'Stored question',
      description: 'The original question must survive refresh.',
      attachment_ids: [],
    },
  };
  const scope = `${accountSessionStorageScope(owner)}support:user:new`;
  sessionStorage.setItem(scope, JSON.stringify(stored));
  sessionStorage.setItem(
    `${accountSessionStorageScope({ id: '99', issuer: owner.issuer })}support:user:new`,
    JSON.stringify({ ...stored, key: '00000000-0000-4000-8000-000000000099' }),
  );
  const port = actions();
  reads();
  render(
    <Scope>
      <SupportNewPage bootstrap={bootstrapInitial({ ok: true, data: bootstrap })} actions={port} />
    </Scope>,
  );
  await screen.findByText(/previous submission is awaiting confirmation/);
  expect(screen.getByLabelText('Subject')).toHaveValue('Stored question');
  fireEvent.click(screen.getByRole('button', { name: 'Retry original submission' }));
  await waitFor(() => expect(port.create).toHaveBeenCalledWith(stored));
});
test('storage failure prevents sending an operation that cannot be recovered', async () => {
  const port = actions();
  reads();
  render(
    <Scope>
      <SupportNewPage bootstrap={bootstrapInitial({ ok: true, data: bootstrap })} actions={port} />
    </Scope>,
  );
  await fillCreate();
  const storage = vi.spyOn(sessionStorage, 'setItem').mockImplementation(() => {
    throw new Error('disabled');
  });
  fireEvent.click(screen.getByRole('button', { name: 'Submit ticket' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('cannot save the submission');
  expect(port.create).not.toHaveBeenCalled();
  storage.mockRestore();
});
test('a restored reply rejected as closed preserves its text and refreshes the authoritative status', async () => {
  const port = actions();
  const remote = reads();
  sessionStorage.setItem(
    `${accountSessionStorageScope(owner)}support:user:${ticketId}`,
    JSON.stringify({ key, input: { content: 'Keep this reply draft.', attachment_ids: [] } }),
  );
  vi.mocked(port.reply).mockResolvedValue({
    ok: false,
    error: { kind: 'business', httpStatus: 409, upstreamCode: 'support_ticket_closed' },
  });
  vi.mocked(remote.read).mockResolvedValue({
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
  fireEvent.click(await screen.findByRole('button', { name: 'Retry original submission' }));
  await waitFor(() => expect(remote.read).toHaveBeenCalledWith(ticketId, 1));
  expect(screen.getByRole('textbox', { name: 'Reply' })).toHaveValue('Keep this reply draft.');
  expect(screen.getByRole('button', { name: 'Send reply' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Reopen ticket' })).toBeEnabled();
});
test('a status version conflict requests fresh state without applying an automatic second mutation', async () => {
  const port = actions();
  const remote = reads();
  vi.mocked(port.status).mockResolvedValue({
    ok: false,
    error: { kind: 'business', httpStatus: 409, upstreamCode: 'support_version_conflict' },
  });
  vi.mocked(remote.read).mockResolvedValue({
    ok: true,
    data: { ...conversation, ticket: { ...ticket, status: 'resolved', version: 5 } },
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
  await waitFor(() => expect(remote.read).toHaveBeenCalledWith(ticketId, 1));
  expect(port.status).toHaveBeenCalledExactlyOnceWith(ticketId, { status: 'closed', version: 4 });
  expect(screen.getByRole('alert')).toHaveTextContent('ticket changed');
  expect(await screen.findByRole('button', { name: 'Reopen ticket' })).toBeEnabled();
});
test('successful replay reloads current metadata and latest messages instead of trusting the old snapshot', async () => {
  const port = actions();
  const remote = reads();
  vi.mocked(port.reply).mockResolvedValue({
    ok: true,
    data: { ...mutation, ticket: { ...ticket, version: 1 }, reused: true },
  });
  vi.mocked(remote.read)
    .mockResolvedValueOnce({
      ok: true,
      data: { ...conversation, messages: { ...conversation.messages, total: 21 } },
    })
    .mockResolvedValueOnce({
      ok: true,
      data: {
        ...conversation,
        ticket: { ...ticket, version: 9 },
        messages: { ...conversation.messages, page: 2, total: 21 },
      },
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
  await waitFor(() => expect(screen.getByRole('button', { name: 'Send reply' })).toBeEnabled());
  fireEvent.change(screen.getByRole('textbox', { name: 'Reply' }), {
    target: { value: 'This reply must not be duplicated.' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Send reply' }));
  await waitFor(() => expect(remote.read).toHaveBeenCalledWith(ticketId, 2));
  await screen.findByText('Reply sent.');
  fireEvent.click(screen.getByRole('button', { name: 'Close ticket' }));
  fireEvent.click(
    within(screen.getByRole('dialog', { name: 'Close ticket' })).getByRole('button', {
      name: 'Close ticket',
    }),
  );
  await waitFor(() =>
    expect(port.status).toHaveBeenCalledWith(ticketId, { status: 'closed', version: 9 }),
  );
});
test('message text stays inert HTML and private previews release their Blob URL when closed', async () => {
  const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:private-screenshot');
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValue(
        new Response(new Uint8Array([1]), { headers: { 'Content-Type': 'image/png' } }),
      ),
  );
  const { attachment } = await import('../testing/support-fixture');
  const data = {
    ...conversation,
    messages: {
      ...conversation.messages,
      items: [
        {
          ...conversation.messages.items[0],
          content: '<img src=x onerror=alert(1)>',
          attachments: [attachment],
        },
      ],
    },
  };
  const view = render(
    <Scope>
      <SupportDetailPage
        bootstrap={bootstrapInitial({ ok: true, data: bootstrap })}
        initial={detailInitial({ ok: true, data })}
        actions={actions()}
        id={ticketId}
      />
    </Scope>,
  );
  expect(screen.getByText('<img src=x onerror=alert(1)>')).toBeVisible();
  expect(view.container.querySelector('img')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'View screenshot' }));
  await screen.findByRole('img', { name: 'Screenshots' });
  expect(create).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: 'Close preview' }));
  expect(revoke).toHaveBeenCalledWith('blob:private-screenshot');
  view.unmount();
  vi.unstubAllGlobals();
});
test('an attachment response that arrives after leaving the ticket creates no object URL', async () => {
  const result = Promise.withResolvers<Response>();
  const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:late');
  const fetcher = vi.fn().mockReturnValue(result.promise);
  vi.stubGlobal('fetch', fetcher);
  const { attachment } = await import('../testing/support-fixture');
  const data = {
    ...conversation,
    messages: {
      ...conversation.messages,
      items: [{ ...conversation.messages.items[0], attachments: [attachment] }],
    },
  };
  const view = render(
    <Scope>
      <SupportDetailPage
        bootstrap={bootstrapInitial({ ok: true, data: bootstrap })}
        initial={detailInitial({ ok: true, data })}
        actions={actions()}
        id={ticketId}
      />
    </Scope>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'View screenshot' }));
  view.unmount();
  await act(async () => {
    result.resolve(new Response(new Uint8Array([1]), { headers: { 'Content-Type': 'image/png' } }));
    await result.promise;
  });
  expect(fetcher.mock.calls[0][1].signal.aborted).toBe(true);
  expect(create).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});
test('permission failures remove previously loaded ticket contents and retain the error', async () => {
  const remote = reads();
  vi.mocked(remote.list).mockResolvedValue({ ok: false, error: { kind: 'forbidden' } });
  render(
    <Scope>
      <SupportListPage
        bootstrap={bootstrapInitial({ ok: true, data: bootstrap })}
        initial={listInitial({ ok: true, data: { items: [ticket], total: 1, page: 1, size: 20 } })}
      />
    </Scope>,
  );
  expect(screen.getByRole('link', { name: ticket.title })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  await screen.findByRole('alert');
  expect(screen.queryByRole('link', { name: ticket.title })).toBeNull();
});
test('new ticket page pre-fills the request ID context when opened from a token record', async () => {
  reads();
  render(
    <Scope>
      <SupportNewPage
        bootstrap={bootstrapInitial({ ok: true, data: bootstrap })}
        actions={actions()}
        initialContext={{ type: 'request', id: 'req_demo_991' }}
      />
    </Scope>,
  );
  await waitFor(() => expect(screen.getByRole('button', { name: 'Submit ticket' })).toBeEnabled());
  expect(screen.getByLabelText('Description')).toHaveValue('Request ID: req_demo_991\n');
});
