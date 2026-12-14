import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { SupportDetailPage, SupportListPage, SupportNewPage } from '../index';
import { parseSupportPageSearchParams } from '../support-query-contract';
import { readSupportReferences } from '../support-references.server';
import { createConsoleRequest } from '../../service/server';
import {
  actions,
  attachment,
  bootstrap,
  bootstrapInitial,
  conversation,
  detailInitial,
  listInitial,
  owner,
  reads,
  Scope,
  ticket,
  ticketId,
  upload,
} from '../testing/support-fixture';

vi.mock('../../account', () => ({
  useConsoleAccount: () => owner,
  useConsoleErrorRecovery: () => {},
}));
const navigation = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('../../../../lib/navigation', () => ({
  useRouter: () => navigation,
  Link: (props: React.ComponentProps<'a'>) => <a {...props} />,
}));

beforeEach(() => {
  sessionStorage.clear();
  navigation.push.mockClear();
  window.history.replaceState(null, '', '/en/console/support');
});
afterEach(() => vi.unstubAllGlobals());

function renderDetail(data = conversation, port = actions()) {
  return render(
    <Scope>
      <SupportDetailPage
        bootstrap={bootstrapInitial({ ok: true, data: bootstrap })}
        initial={detailInitial({ ok: true, data })}
        actions={port}
        id={ticketId}
      />
    </Scope>,
  );
}

test('background conversation refresh keeps the reply textarea enabled and focused while typing', async () => {
  const pendingRead = Promise.withResolvers<Response>();
  vi.stubGlobal('fetch', vi.fn().mockReturnValue(pendingRead.promise));
  renderDetail();
  const reply = screen.getByRole('textbox', { name: 'Reply' });
  await waitFor(() => expect(reply).toBeEnabled());
  reply.focus();
  fireEvent.change(reply, { target: { value: 'Typing a reply while refreshing' } });
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  expect(reply).toBeEnabled();
  expect(reply.closest('fieldset')?.disabled).toBe(false);
  expect(reply).toHaveValue('Typing a reply while refreshing');
  await act(async () => {
    pendingRead.resolve(Response.json({ ok: true, data: conversation }));
    await pendingRead.promise;
  });
  expect(reply).toBeEnabled();
});

test('pressing Enter in reference search runs a trimmed query without submitting the outer ticket form', async () => {
  const user = userEvent.setup();
  const port = actions();
  const remote = reads();
  remote.references.mockResolvedValue({
    ok: true,
    data: {
      items: [
        {
          type: 'task',
          id: 'task_demo_1',
          model: 'gpt-5',
          status: 'failed',
          created_at: '2026-11-05T08:00:00.000Z',
        },
      ],
      total: 1,
      page: 1,
      size: 20,
    },
  });
  render(
    <Scope>
      <SupportNewPage bootstrap={bootstrapInitial({ ok: true, data: bootstrap })} actions={port} />
    </Scope>,
  );
  await waitFor(() => expect(screen.getByRole('button', { name: 'Submit ticket' })).toBeEnabled());
  await user.click(screen.getByRole('combobox', { name: 'Type' }));
  await user.click(screen.getByRole('option', { name: 'Generation' }));
  const searchInput = screen.getByLabelText('Exact task or request ID');
  fireEvent.change(searchInput, { target: { value: '  task_demo_1  ' } });
  fireEvent.keyDown(searchInput, { key: 'Enter' });
  await waitFor(() =>
    expect(remote.references).toHaveBeenCalledWith({
      type: 'task',
      page: '1',
      search: 'task_demo_1',
    }),
  );
  expect(port.create).not.toHaveBeenCalled();
  expect(await screen.findByText('gpt-5')).toBeVisible();
  expect(screen.getByText('failed')).toBeVisible();
});

test('pending intent offers an explicit Start a new submission action to unlock editing after network failure', async () => {
  const port = actions();
  vi.mocked(port.create).mockResolvedValueOnce({ ok: false, error: { kind: 'network' } });
  render(
    <Scope>
      <SupportNewPage bootstrap={bootstrapInitial({ ok: true, data: bootstrap })} actions={port} />
    </Scope>,
  );
  await waitFor(() => expect(screen.getByRole('button', { name: 'Submit ticket' })).toBeEnabled());
  fireEvent.change(screen.getByLabelText('Subject'), { target: { value: 'Timeout issue' } });
  fireEvent.change(screen.getByLabelText('Description'), {
    target: { value: 'This submission times out before confirmation.' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Submit ticket' }));
  await screen.findByRole('button', { name: 'Retry original submission' });
  expect(screen.getByLabelText('Description')).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Start a new submission' }));
  await waitFor(() => expect(screen.getByLabelText('Description')).toBeEnabled());
  expect(screen.getByLabelText('Subject')).toHaveValue('Timeout issue');
  expect(screen.getByLabelText('Description')).toHaveValue(
    'This submission times out before confirmation.',
  );
});

test('cancelling close ticket confirmation dialog prevents closing while confirming closes once', async () => {
  const port = actions();
  reads();
  renderDetail(conversation, port);
  fireEvent.click(screen.getByRole('button', { name: 'Close ticket' }));
  const dialog = screen.getByRole('dialog', { name: 'Close ticket' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(port.status).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Close ticket' }));
  fireEvent.click(
    within(screen.getByRole('dialog', { name: 'Close ticket' })).getByRole('button', {
      name: 'Close ticket',
    }),
  );
  await waitFor(() =>
    expect(port.status).toHaveBeenCalledExactlyOnceWith(ticketId, { status: 'closed', version: 4 }),
  );
});

test('a matching account reference from a request deep link binds a generation ticket', async () => {
  const port = actions();
  reads().references.mockResolvedValue({
    ok: true,
    data: { items: [{ type: 'request', id: 'req_demo_991' }], total: 1, page: 1, size: 20 },
  });
  render(
    <Scope>
      <SupportNewPage
        bootstrap={bootstrapInitial({ ok: true, data: bootstrap })}
        actions={port}
        initialContext={{ type: 'request', id: 'req_demo_991' }}
      />
    </Scope>,
  );
  await waitFor(() => expect(screen.getByRole('button', { name: 'Submit ticket' })).toBeEnabled());
  expect(screen.getByRole('combobox', { name: 'Type' })).toHaveTextContent('Generation');
  expect(await screen.findByRole('button', { name: 'Copy: Request' })).toBeVisible();
  fireEvent.change(screen.getByLabelText('Subject'), { target: { value: 'Failed request' } });
  fireEvent.change(screen.getByLabelText('Description'), {
    target: { value: 'Request ID: req_demo_991 failed with unexpected output.' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Submit ticket' }));
  await waitFor(() =>
    expect(port.create).toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.objectContaining({
          type: 'generation',
          reference: { type: 'request', id: 'req_demo_991' },
        }),
      }),
    ),
  );
});

test('uploading a screenshot leaves text inputs editable and supports clipboard image paste', async () => {
  const pending = Promise.withResolvers<Response>();
  const fetcher = vi.fn().mockReturnValue(pending.promise);
  vi.stubGlobal('fetch', fetcher);
  render(
    <Scope>
      <SupportNewPage
        bootstrap={bootstrapInitial({ ok: true, data: bootstrap })}
        actions={actions()}
      />
    </Scope>,
  );
  await waitFor(() => expect(screen.getByRole('button', { name: 'Submit ticket' })).toBeEnabled());
  const description = screen.getByLabelText('Description');
  const pasted = new File(['png'], 'pasted.png', { type: 'image/png' });
  fireEvent.paste(description, { clipboardData: { files: [pasted] } });
  expect(screen.getByText('pasted.png')).toBeVisible();
  expect(description).toBeEnabled();
  expect(screen.getByLabelText('Subject')).toBeEnabled();
  expect(screen.getByRole('button', { name: 'Submit ticket' })).toBeDisabled();
  await act(async () => {
    pending.resolve(Response.json({ ok: true, data: upload }));
    await pending.promise;
  });
  expect(await screen.findByRole('button', { name: /^Remove screenshot/ })).toBeEnabled();
});

test('recent status records suppress redundant same-status arrows and keep real transitions', () => {
  const data = {
    ...conversation,
    messages: {
      ...conversation.messages,
      events: [
        {
          actor_id: '6',
          actor_role: 'user' as const,
          previous_status: 'open' as const,
          new_status: 'open' as const,
          version: 2,
          created_at: '2026-11-05T08:05:00.000Z',
        },
        {
          actor_id: '6',
          actor_role: 'user' as const,
          previous_status: 'open' as const,
          new_status: 'closed' as const,
          version: 3,
          created_at: '2026-11-05T08:10:00.000Z',
        },
      ],
    },
  };
  renderDetail(data);
  fireEvent.click(screen.getByRole('button', { name: /Recent status records/ }));
  const items = screen.getAllByRole('listitem');
  expect(items).toHaveLength(2);
  expect(within(items[0]).getAllByText('Open')).toHaveLength(1);
  expect(within(items[1]).getByText('Open')).toBeVisible();
  expect(within(items[1]).getByText('Closed')).toBeVisible();
});

test('expanded message screenshot opens fullscreen lightbox on click and revokes Blob URL on hide', async () => {
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:lightbox-img');
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValue(
        new Response(new Uint8Array([1, 2, 3]), { headers: { 'Content-Type': 'image/png' } }),
      ),
  );
  const data = {
    ...conversation,
    messages: {
      ...conversation.messages,
      items: [{ ...conversation.messages.items[0], attachments: [attachment] }],
    },
  };
  renderDetail(data);
  const toggle = screen.getByRole('button', { name: 'View screenshot' });
  toggle.focus();
  fireEvent.click(toggle);
  await screen.findByRole('img', { name: 'Screenshots' });
  expect(toggle).toHaveAttribute('aria-expanded', 'true');
  expect(toggle).toHaveFocus();
  expect(screen.getAllByText('0.1 KB')).toHaveLength(1);
  expect(screen.getByRole('link', { name: `${attachment.id}.png` })).toHaveAttribute(
    'href',
    'blob:lightbox-img',
  );
  fireEvent.click(screen.getByRole('button', { name: 'View screenshot' }));
  expect(await screen.findByRole('dialog', { name: 'Screenshots' })).toBeVisible();
  fireEvent.click(
    within(screen.getByRole('dialog')).getByRole('button', { name: 'Close preview' }),
  );
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  fireEvent.click(screen.getByRole('button', { name: 'Close preview' }));
  expect(toggle).toHaveAttribute('aria-expanded', 'false');
  expect(revoke).toHaveBeenCalledWith('blob:lightbox-img');
});

test('list filters synchronize with URL search params and reset button clears active filters', async () => {
  const remote = reads();
  remote.list.mockResolvedValue({ ok: true, data: { items: [], total: 0, page: 1, size: 20 } });
  render(
    <Scope>
      <SupportListPage
        bootstrap={bootstrapInitial({ ok: true, data: bootstrap })}
        initial={listInitial({ ok: true, data: { items: [ticket], total: 1, page: 1, size: 20 } })}
      />
    </Scope>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Closed' }));
  await waitFor(() => expect(window.location.search).toBe('?status=closed'));
  expect(await screen.findByText('No tickets match these filters.')).toBeVisible();
  expect(screen.queryByText(/Select a ticket from the queue/)).not.toBeInTheDocument();
  const resetButtons = screen.getAllByRole('button', { name: 'Reset' });
  fireEvent.click(resetButtons[0]);
  await waitFor(() => expect(window.location.search).toBe(''));
  expect(screen.queryByText('No tickets match these filters.')).toBeNull();
});

test('an empty inbox without filters does not suggest a failed search', async () => {
  render(
    <Scope>
      <SupportListPage
        bootstrap={bootstrapInitial({ ok: true, data: bootstrap })}
        initial={listInitial({ ok: true, data: { items: [], total: 0, page: 1, size: 20 } })}
      />
    </Scope>,
  );
  expect(await screen.findByText('No tickets yet.')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Reset' })).toBeNull();
});

test('parseSupportPageSearchParams extracts valid filters and readSupportReferences preserves only safe display metadata', async () => {
  expect(
    parseSupportPageSearchParams(
      { status: 'open', type: 'billing', page: '2', user_id: '42' },
      'user',
    ),
  ).toEqual({ page: 2, size: 20, status: 'open', type: 'billing' });
  expect(
    parseSupportPageSearchParams({ status: 'open', user_id: ' 42 ', page: '3' }, 'admin'),
  ).toEqual({ page: 3, size: 20, status: 'open', user_id: '42' });
  expect(parseSupportPageSearchParams({ status: 'invalid', page: '0' }, 'user')).toEqual({
    page: 1,
    size: 20,
  });

  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
    Response.json({
      success: true,
      data: {
        items: [
          {
            task_id: 'task_meta_1',
            properties: { origin_model_name: 'veo-3' },
            status: 'SUCCESS',
            created_at: 1762329600,
            upstream_task_id: 'secret-provider-id',
          },
        ],
        total: 1,
        page: 1,
        page_size: 20,
      },
    }),
  );
  const result = await readSupportReferences(
    createConsoleRequest(
      {
        accessToken: 'token',
        upstreamUrl: 'https://api.oneaster.test',
        timeoutMs: 1000,
      },
      fetcher,
    ),
    { type: 'task', page: 1, search: '' },
  );
  expect(result).toEqual({
    ok: true,
    data: {
      items: [
        {
          type: 'task',
          id: 'task_meta_1',
          model: 'veo-3',
          status: 'SUCCESS',
          created_at: '2025-11-05T08:00:00.000Z',
        },
      ],
      total: 1,
      page: 1,
      size: 20,
    },
  });
});
