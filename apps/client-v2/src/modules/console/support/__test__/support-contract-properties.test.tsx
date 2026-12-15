import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { AuthResult } from '../../../auth';
import { getAuthReturnTo } from '../../../auth';
import { SupportDetailPage, SupportListPage, SupportNewPage } from '../index';
import {
  parseSupportListParameters,
  parseSupportPageSearchParams,
} from '../support-query-contract';
import { readSupportReferences } from '../support-references.server';
import type { SupportMutation } from '../support-contract';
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
  ticketId,
} from '../testing/support-fixture';

vi.mock('../../account', () => ({
  useConsoleAccount: () => owner,
  useConsoleErrorRecovery: () => {},
}));
vi.mock('../../../../lib/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  Link: (props: React.ComponentProps<'a'>) => <a {...props} />,
}));
beforeEach(() => {
  sessionStorage.clear();
  window.history.replaceState(null, '', '/en/console/support');
});
afterEach(() => vi.unstubAllGlobals());

const nativeCases = [
  {
    type: 'task',
    path: '/api/task/self',
    row: {
      task_id: 'task_A',
      action: 'text_to_video',
      properties: { origin_model_name: 'veo-3', upstream_model_name: 'private-model' },
      status: 'SUCCESS',
    },
    projection: { type: 'task', id: 'task_A', model: 'veo-3', status: 'SUCCESS' },
  },
  {
    type: 'request',
    path: '/api/log/self',
    row: { request_id: 'req_A', model_name: 'gpt-5', upstream_request_id: 'supplier-id' },
    projection: { type: 'request', id: 'req_A', model: 'gpt-5' },
  },
] as const;

test.each(nativeCases.flatMap((native) => [1, 2, 10000].map((page) => ({ ...native, page }))))(
  '$type references preserve identity and native pagination on page $page with only their protocol metadata',
  async ({ type, path, row, projection, page }) => {
    const request = vi.fn().mockResolvedValue({
      ok: true,
      data: {
        page,
        page_size: 20,
        total: 200000,
        items: [{ ...row, id: 123, created_at: 1762329600 }],
      },
    });
    expect(await readSupportReferences(request, { type, page, search: projection.id })).toEqual({
      ok: true,
      data: {
        page,
        size: 20,
        total: 200000,
        items: [{ ...projection, created_at: '2025-11-05T08:00:00.000Z' }],
      },
    });
    expect(request).toHaveBeenCalledExactlyOnceWith({
      path,
      query: { p: String(page), page_size: '20', [`${type}_id`]: projection.id },
    });
  },
);

test.each([0, 1, 19, 20, 21])(
  'an out-of-range unfiltered list page offers a first-page action with %i matching tickets',
  async (total) => {
    const remote = reads();
    const query = { page: 10000, size: 20 };
    render(
      <Scope>
        <SupportListPage
          bootstrap={bootstrapInitial({ ok: true, data: bootstrap })}
          initial={listInitial({ ok: true, data: { items: [], total, ...query } }, 'user', query)}
          initialQuery={query}
        />
      </Scope>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Back to tickets' }));
    await waitFor(() =>
      expect(remote.list).toHaveBeenCalledWith({ mode: 'user', page: '1', size: '20' }),
    );
  },
);

test.each(['draft', 'pending reply'] as const)(
  'changing to an uncached message page preserves the %s and applies confirmed replies',
  async (stage) => {
    const port = actions();
    const remote = reads();
    const pendingPage = Promise.withResolvers<AuthResult<typeof conversation>>();
    const pendingReply = Promise.withResolvers<AuthResult<SupportMutation>>();
    const first = { ...conversation, messages: { ...conversation.messages, total: 25 } };
    const second = {
      ...first,
      messages: {
        ...first.messages,
        page: 2,
        items: [{ ...first.messages.items[0], content: 'A message from page two' }],
      },
    };
    remote.read.mockImplementation((_id, page: number) =>
      page === 2 ? pendingPage.promise : Promise.resolve({ ok: true, data: first }),
    );
    vi.mocked(port.reply).mockReturnValue(pendingReply.promise);
    render(
      <Scope>
        <SupportDetailPage
          bootstrap={bootstrapInitial({ ok: true, data: bootstrap })}
          initial={detailInitial({ ok: true, data: first })}
          actions={port}
          id={ticketId}
        />
      </Scope>,
    );
    const reply = await screen.findByRole('textbox', { name: 'Reply' });
    const submit = screen.getByRole('button', { name: 'Send reply' });
    await waitFor(() => expect(submit).toBeEnabled());
    fireEvent.change(reply, { target: { value: 'Keep this reply through pagination.' } });
    if (stage === 'pending reply') fireEvent.click(submit);
    fireEvent.click(screen.getByRole('button', { name: /next page/i }));
    await waitFor(() => expect(remote.read).toHaveBeenCalledWith(ticketId, 2));
    expect(screen.getByRole('textbox', { name: 'Reply' })).toBe(reply);
    await act(async () => {
      pendingPage.resolve({ ok: true, data: second });
      await pendingPage.promise;
    });
    expect(await screen.findByText('A message from page two')).toBeVisible();
    expect(reply).toHaveValue('Keep this reply through pagination.');
    if (stage === 'draft') fireEvent.click(submit);
    await act(async () => {
      pendingReply.resolve({ ok: true, data: mutation });
      await pendingReply.promise;
    });
    expect(await screen.findByText('Reply sent.')).toBeVisible();
    expect(port.reply).toHaveBeenCalledOnce();
  },
);

test.each(
  (['request', 'task'] as const).flatMap((type) =>
    ['empty', 'different'].map((outcome) => ({ type, outcome })),
  ),
)(
  'a $type deep link cannot bind a reference when its lookup is $outcome',
  async ({ type, outcome }) => {
    const remote = reads();
    const port = actions();
    const id = `${type}-missing`;
    const items = outcome === 'empty' ? [] : [{ type, id: `${type}-other` }];
    remote.references.mockResolvedValue({
      ok: true,
      data: { items, total: items.length, page: 1, size: 20 },
    });
    render(
      <Scope>
        <SupportNewPage
          bootstrap={bootstrapInitial({ ok: true, data: bootstrap })}
          actions={port}
          initialContext={{ type, id }}
        />
      </Scope>,
    );
    await waitFor(() =>
      expect(remote.references).toHaveBeenCalledWith({ type, search: id, page: '1' }),
    );
    await screen.findByText(
      outcome === 'empty' ? 'No matching records.' : /Support could not be reached/,
    );
    fireEvent.change(screen.getByLabelText('Subject'), {
      target: { value: 'Check linked record' },
    });
    fireEvent.change(screen.getByLabelText('Description'), {
      target: { value: 'Investigate the request in this report.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Submit ticket' }));
    expect(screen.queryByRole('button', { name: /^Copy:/ })).toBeNull();
    expect(port.create).not.toHaveBeenCalled();
  },
);

test.each(['bad', '01', '10001', '9007199254740992'])(
  'an invalid list page %s cannot drop independent exact filters',
  (page) => {
    const query = parseSupportPageSearchParams(
      { page, status: 'open', type: 'invalid', user_id: '42' },
      'admin',
    );
    expect(query).toEqual({ page: 1, size: 20, status: 'open', user_id: '42' });
    const params = new URLSearchParams({
      mode: 'admin',
      page: String(query.page),
      status: 'open',
      user_id: '42',
    });
    expect(parseSupportListParameters(params)).toEqual({ mode: 'admin', query });
  },
);

test.each(['', '/manage'])('login return preserves %s support detail UUID paths', (mode) => {
  for (const suffix of ['1', 'a', 'f']) {
    const path = `/console/support${mode}/${ticketId.slice(0, -1)}${suffix}?page=2`;
    expect(getAuthReturnTo(path)).toBe(path);
    expect(getAuthReturnTo(path.replace('?page=2', '/extra'))).toBe('/console');
  }
});

test.each([
  { title: 'Nine chars!', content: 'This is a valid description within limits.' },
  { title: 'Issue', content: 'This text is too short.' },
  { title: 'Issue', content: 'This report exceeds the current description length cap.' },
])(
  'a new intent respects published capability limits for $title / $content',
  async ({ title, content }) => {
    if (!bootstrap.capabilities.enabled)
      throw new Error('This scenario requires support to be enabled');
    const port = actions();
    render(
      <Scope>
        <SupportNewPage
          bootstrap={bootstrapInitial({
            ok: true,
            data: {
              ...bootstrap,
              capabilities: {
                ...bootstrap.capabilities,
                max_title_characters: 8,
                min_description_characters: 30,
                max_content_characters: 44,
              },
            },
          })}
          actions={port}
        />
      </Scope>,
    );
    const submit = screen.getByRole('button', { name: 'Submit ticket' });
    await waitFor(() => expect(submit).toBeEnabled());
    fireEvent.change(screen.getByLabelText('Subject'), { target: { value: title } });
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: content } });
    fireEvent.click(submit);
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(port.create).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Subject'), { target: { value: 'Issue' } });
    fireEvent.change(screen.getByLabelText('Description'), {
      target: { value: 'This is the corrected support description.' },
    });
    fireEvent.click(submit);
    await waitFor(() => expect(port.create).toHaveBeenCalledOnce());
  },
);

test('a completed status refresh does not notify after leaving the ticket', async () => {
  const port = actions();
  const remote = reads();
  const read = Promise.withResolvers<AuthResult<typeof conversation>>();
  remote.read.mockReturnValue(read.promise);
  const view = render(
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
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close ticket' }));
  await waitFor(() => expect(remote.read).toHaveBeenCalledWith(ticketId, 1));
  expect(screen.getByRole('button', { name: 'Close ticket' })).toBeDisabled();
  view.rerender(
    <Scope>
      <p>Moved to another page</p>
    </Scope>,
  );
  await act(async () => {
    read.resolve({ ok: true, data: conversation });
    await read.promise;
  });
  expect(screen.queryByText('Operation completed')).toBeNull();
});
