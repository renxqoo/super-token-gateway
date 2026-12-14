import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { SupportDetailPage, SupportListPage, SupportNewPage } from '../index';
import {
  actions,
  bootstrap,
  bootstrapInitial,
  conversation,
  detailInitial,
  listInitial,
  mutation,
  owner,
  reads,
  Scope,
  ticket,
} from '../testing/support-fixture';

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
afterEach(() => vi.unstubAllGlobals());

const second = { ...ticket, id: '00000000-0000-4000-8000-000000000009', title: 'Second issue' };
const list = { items: [ticket], total: 1, page: 1, size: 20 };
function openQueue() {
  const remote = reads();
  const port = actions();
  render(
    <Scope>
      <SupportListPage
        bootstrap={bootstrapInitial({ ok: true, data: bootstrap })}
        initial={listInitial({ ok: true, data: list })}
        actions={port}
      />
    </Scope>,
  );
  return { remote, port };
}

function ticketRow() {
  return screen.getByRole('row', { name: /A support question/ });
}
function back() {
  fireEvent.click(screen.getByRole('link', { name: 'Back to tickets' }));
}
async function openTicket() {
  fireEvent.click(await screen.findByRole('link', { name: ticket.title }));
  return screen.findByRole('textbox', { name: 'Reply' });
}

test('the list never opens or requests the first conversation before a ticket is chosen', async () => {
  const { remote } = openQueue();
  await screen.findByRole('link', { name: ticket.title });
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  await waitFor(() => expect(remote.list).toHaveBeenCalledOnce());
  await waitFor(() => expect(screen.getByRole('button', { name: 'Refresh' })).toBeEnabled());
  expect(remote.read).not.toHaveBeenCalled();
  expect(screen.queryByRole('region', { name: 'Conversation' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Close ticket' })).toBeNull();
});

test('submitting replaces the form with the returned ticket even when it is not the first result', async () => {
  const { remote, port } = openQueue();
  const reply = await openTicket();
  fireEvent.change(reply, { target: { value: 'Return to this draft' } });
  back();
  fireEvent.click(await screen.findByRole('link', { name: 'New ticket' }));
  const form = await screen.findByRole('form', { name: 'New ticket' });
  expect(window.location.pathname).toBe('/console/support/new');
  expect(screen.queryByRole('link', { name: ticket.title })).toBeNull();
  expect(screen.queryByRole('textbox', { name: 'Reply' })).toBeNull();
  const body = 'Please check the second support request.';
  fireEvent.change(within(form).getByLabelText('Subject'), { target: { value: second.title } });
  fireEvent.change(within(form).getByLabelText('Description'), { target: { value: body } });
  vi.mocked(port.create).mockResolvedValue({ ok: true, data: { ...mutation, ticket: second } });
  remote.list.mockResolvedValue({ ok: true, data: { ...list, items: [ticket, second], total: 2 } });
  remote.read.mockImplementation((id: string) =>
    Promise.resolve({
      ok: true,
      data:
        id === ticket.id
          ? conversation
          : {
              ticket: second,
              messages: {
                ...conversation.messages,
                items: [{ ...conversation.messages.items[0], content: body }],
              },
            },
    }),
  );
  const submit = within(form).getByRole('button', { name: 'Submit ticket' });
  await waitFor(() => expect(submit).toBeEnabled());
  fireEvent.click(submit);
  const thread = await screen.findByRole('region', { name: 'Conversation' });
  expect(await within(thread).findByText(body)).toBeVisible();
  expect(window.location.pathname).toBe(`/console/support/${second.id}`);
  expect(screen.getByRole('heading', { name: second.title })).toBeVisible();
  expect(screen.queryByRole('link', { name: ticket.title })).toBeNull();
  expect(screen.getByRole('textbox', { name: 'Reply' })).toHaveValue('');
  back();
  expect(await screen.findByRole('link', { name: second.title })).toBeVisible();
  expect(await openTicket()).toHaveValue('Return to this draft');
});

test('opening the new ticket URL loads only the form and does not request unrelated tickets', async () => {
  const remote = reads();
  render(
    <Scope>
      <SupportNewPage
        bootstrap={bootstrapInitial({ ok: true, data: bootstrap })}
        actions={actions()}
      />
    </Scope>,
  );
  expect(await screen.findByRole('form', { name: 'New ticket' })).toBeVisible();
  expect(screen.queryByRole('link', { name: ticket.title })).toBeNull();
  expect(remote.list).not.toHaveBeenCalled();
  expect(remote.read).not.toHaveBeenCalled();
});

test('a ticket URL only loads its conversation and returns to the filtered list at the same row', async () => {
  const remote = reads();
  render(
    <Scope>
      <SupportDetailPage
        bootstrap={bootstrapInitial({ ok: true, data: bootstrap })}
        initial={detailInitial({ ok: true, data: { ...conversation, ticket: second } }, 'user', {
          id: second.id,
        })}
        actions={actions()}
        id={second.id}
        initialQuery={{ page: 3, size: 20, status: 'open' }}
      />
    </Scope>,
  );
  await waitFor(() => expect(screen.getByRole('textbox', { name: 'Reply' })).toBeEnabled());
  expect(remote.list).not.toHaveBeenCalled();
  expect(screen.getByRole('link', { name: 'Back to tickets' })).toHaveAttribute(
    'href',
    `/console/support?status=open&page=3#ticket-${second.id}`,
  );
  expect(screen.getByRole('heading', { name: second.title })).toBeVisible();
  expect(screen.getByRole('textbox', { name: 'Reply' })).toBeEnabled();
});

test('refresh only updates the current conversation without losing a draft', async () => {
  const { remote } = openQueue();
  const reply = await openTicket();
  fireEvent.change(reply, { target: { value: 'Unsent text' } });
  remote.list.mockResolvedValue({ ok: true, data: { ...list, items: [second, ticket], total: 2 } });
  remote.read.mockResolvedValue({
    ok: true,
    data: {
      ...conversation,
      messages: {
        ...conversation.messages,
        items: [{ ...conversation.messages.items[0], content: 'Fresh message' }],
      },
    },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  expect(await screen.findByText('Fresh message')).toBeVisible();
  expect(remote.list).not.toHaveBeenCalled();
  expect(screen.getByRole('textbox', { name: 'Reply' })).toHaveValue('Unsent text');
});

test('a denied conversation never exposes reply or close actions from the queue summary', async () => {
  const remote = reads();
  remote.read.mockResolvedValue({ ok: false, error: { kind: 'forbidden' } });
  render(
    <Scope>
      <SupportListPage
        bootstrap={bootstrapInitial({ ok: true, data: bootstrap })}
        actions={actions()}
      />
    </Scope>,
  );
  fireEvent.click(await screen.findByRole('link', { name: ticket.title }));
  expect(await screen.findByRole('alert')).toHaveTextContent(/not allowed/);
  expect(screen.queryByRole('textbox', { name: 'Reply' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Close ticket' })).toBeNull();
});

async function createDraft() {
  fireEvent.click(await screen.findByRole('link', { name: 'New ticket' }));
  const form = await screen.findByRole('form', { name: 'New ticket' });
  const submit = within(form).getByRole('button', { name: 'Submit ticket' });
  await waitFor(() => expect(submit).toBeEnabled());
  fireEvent.change(within(form).getByLabelText('Subject'), { target: { value: second.title } });
  fireEvent.change(within(form).getByLabelText('Description'), {
    target: { value: 'This issue still needs an answer.' },
  });
  return submit;
}

test('switching from a new ticket to the queue and back keeps the unsent subject and description', async () => {
  openQueue();
  await createDraft();
  back();
  expect(await openTicket()).toHaveValue('');
  back();
  fireEvent.click(await screen.findByRole('link', { name: 'New ticket' }));
  expect(screen.getByLabelText('Subject')).toHaveValue(second.title);
  expect(screen.getByLabelText('Description')).toHaveValue('This issue still needs an answer.');
});

test('a ticket submitted before switching conversations appears in the queue without a spurious retry', async () => {
  const { remote, port } = openQueue();
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof port.create>>>();
  vi.mocked(port.create).mockReturnValueOnce(pending.promise);
  fireEvent.click(await createDraft());
  expect(port.create).toHaveBeenCalledOnce();
  back();
  await openTicket();
  remote.list.mockResolvedValue({ ok: true, data: { ...list, items: [second, ticket], total: 2 } });
  await act(async () => {
    pending.resolve({ ok: true, data: { ...mutation, ticket: second } });
    await pending.promise;
  });
  expect(screen.getByRole('heading', { name: ticket.title })).toBeVisible();
  back();
  expect(await screen.findByRole('link', { name: second.title })).toBeVisible();
  fireEvent.click(await screen.findByRole('link', { name: 'New ticket' }));
  await waitFor(() => expect(screen.getByLabelText('Subject')).toBeEnabled());
  expect(screen.getByLabelText('Subject')).toHaveValue('');
  expect(screen.queryByRole('button', { name: 'Retry original submission' })).toBeNull();
});

test('a plain new ticket does not inherit the previous request link', async () => {
  const remote = reads();
  const context = { type: 'request' as const, id: 'req_011' };
  remote.references.mockResolvedValue({
    ok: true,
    data: { items: [context], total: 1, page: 1, size: 20 },
  });
  window.history.replaceState(null, '', '/console/support/new?requestId=req_011');
  render(
    <Scope>
      <SupportNewPage
        bootstrap={bootstrapInitial({ ok: true, data: bootstrap })}
        actions={actions()}
        initialContext={context}
      />
    </Scope>,
  );
  await screen.findByRole('button', { name: 'Copy: Request' });
  back();
  await openTicket();
  back();
  fireEvent.click(await screen.findByRole('link', { name: 'New ticket' }));
  expect(screen.getByLabelText('Description')).toHaveValue('');
  expect(screen.queryByRole('button', { name: 'Copy: Request' })).toBeNull();
});

test('returning to the list before close completes updates that row when the change is confirmed', async () => {
  const { port, remote } = openQueue();
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof port.status>>>();
  vi.mocked(port.status).mockReturnValue(pending.promise);
  await openTicket();
  fireEvent.click(screen.getByRole('button', { name: 'Close ticket' }));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close ticket' }));
  expect(port.status).toHaveBeenCalledOnce();
  back();
  expect(within(ticketRow()).getAllByText('Open')[0]).toBeVisible();
  const closed = { ...ticket, status: 'closed' as const, version: 5 };
  remote.list.mockResolvedValue({ ok: true, data: { ...list, items: [closed] } });
  await act(async () => {
    pending.resolve({ ok: true, data: closed });
    await pending.promise;
  });
  await waitFor(() => expect(within(ticketRow()).getAllByText('Closed')[0]).toBeVisible());
  expect(screen.queryByRole('textbox', { name: 'Reply' })).toBeNull();
});

test('a delayed linked ticket creation cannot redirect a separate plain new ticket form', async () => {
  const remote = reads();
  const context = { type: 'request' as const, id: 'req_011' };
  remote.references.mockResolvedValue({ ok: true, data: { ...list, items: [context] } });
  const port = actions();
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof port.create>>>();
  vi.mocked(port.create).mockReturnValue(pending.promise);
  window.history.replaceState(null, '', '/console/support/new?requestId=req_011');
  render(
    <Scope>
      <SupportNewPage
        bootstrap={bootstrapInitial({ ok: true, data: bootstrap })}
        actions={port}
        initialContext={context}
      />
    </Scope>,
  );
  await screen.findByRole('button', { name: 'Copy: Request' });
  fireEvent.change(screen.getByLabelText('Subject'), { target: { value: 'Missing task result' } });
  fireEvent.change(screen.getByLabelText('Description'), {
    target: { value: 'Please check this generation request.' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Submit ticket' }));
  expect(port.create).toHaveBeenCalledOnce();
  back();
  fireEvent.click(await screen.findByRole('link', { name: 'New ticket' }));
  await act(async () => {
    pending.resolve({ ok: true, data: mutation });
    await pending.promise;
  });
  expect(window.location.pathname).toBe('/console/support/new');
  expect(screen.getByLabelText('Subject')).toBeEnabled();
  expect(screen.getByLabelText('Description')).toHaveValue('');
  expect(screen.queryByRole('button', { name: 'Retry original submission' })).toBeNull();
});

test('a rejected submission after leaving the form keeps editable fields instead of requiring a retry', async () => {
  const { port } = openQueue();
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof port.create>>>();
  vi.mocked(port.create).mockReturnValue(pending.promise);
  fireEvent.click(await createDraft());
  expect(port.create).toHaveBeenCalledOnce();
  back();
  await act(async () => {
    pending.resolve({ ok: false, error: { kind: 'validation', httpStatus: 400 } });
    await pending.promise;
  });
  fireEvent.click(await screen.findByRole('link', { name: 'New ticket' }));
  const subject = screen.getByLabelText('Subject');
  await waitFor(() => expect(subject).toBeEnabled());
  expect(subject).toHaveValue(second.title);
  expect(screen.queryByRole('button', { name: 'Retry original submission' })).toBeNull();
});

test('restoring access after a denial does not restore the private reply draft', async () => {
  const { remote } = openQueue();
  const reply = await openTicket();
  fireEvent.change(reply, { target: { value: 'Private unsent reply' } });
  remote.read.mockResolvedValueOnce({ ok: false, error: { kind: 'forbidden', httpStatus: 403 } });
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(/not allowed/);
  expect(screen.queryByRole('textbox', { name: 'Reply' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  expect(await screen.findByRole('textbox', { name: 'Reply' })).toHaveValue('');
});
