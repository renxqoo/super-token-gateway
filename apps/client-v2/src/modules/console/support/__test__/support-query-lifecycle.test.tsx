import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { onlineManager } from '@tanstack/react-query';
import { accountQueryKey } from '../../../../lib/query';
import {
  useSupportBootstrap,
  invalidateSupport,
  useSupportList,
  supportDetailQueryKey,
  supportListQueryKey,
} from '../query';
import { SupportDetailPage, SupportListPage, SupportNewPage } from '../index';
import { supportHarness } from '../testing/query-harness';
import {
  actions,
  attachment,
  bootstrap,
  bootstrapInitial,
  conversation,
  detailInitial,
  mutation,
  owner,
  ticket,
  ticketId,
} from '../testing/support-fixture';

vi.mock('../../account', () => ({
  useConsoleAccount: () => owner,
  useConsoleErrorRecovery: () => {},
}));
vi.mock('../../../../lib/navigation', () => ({
  Link: (props: React.ComponentProps<'a'>) => <a {...props} />,
}));
afterEach(() => {
  vi.unstubAllGlobals();
  onlineManager.setOnline(true);
  sessionStorage.clear();
});

function withScreenshot() {
  return {
    ...conversation,
    messages: {
      ...conversation.messages,
      items: [{ ...conversation.messages.items[0], attachments: [attachment] }],
    },
  };
}
function BootstrapRefresh({ initial }: { initial: ReturnType<typeof bootstrapInitial> }) {
  const query = useSupportBootstrap(initial);
  return (
    <button
      onClick={() => {
        void query.refresh();
      }}
    >
      Refresh capabilities
    </button>
  );
}
test('cached admin conversations and screenshots disappear when bootstrap removes management permission without clearing user data', async () => {
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:admin-screenshot');
  const fetcher = vi.fn<typeof fetch>().mockImplementation((path) => {
    if ((path instanceof Request ? path.url : path.toString()).endsWith('/content'))
      return Promise.resolve(
        new Response(new Uint8Array([1]), { headers: { 'Content-Type': 'image/png' } }),
      );
    return Promise.resolve(Response.json({ ok: true, data: bootstrap }));
  });
  vi.stubGlobal('fetch', fetcher);
  const { Provider, scope } = supportHarness();
  const boot = bootstrapInitial({ ok: true, data: { ...bootstrap, canManage: true } });
  render(
    <Provider>
      <BootstrapRefresh initial={boot} />
      <SupportDetailPage
        bootstrap={boot}
        initial={detailInitial({ ok: true, data: withScreenshot() }, 'admin')}
        id={ticketId}
        mode="admin"
        actions={actions()}
      />
    </Provider>,
  );
  const userKey = accountQueryKey(0, supportListQueryKey(owner, 'user', { page: 1, size: 20 }));
  scope().client.setQueryData(userKey, { data: { items: [ticket], total: 1, page: 1, size: 20 } });
  fireEvent.click(screen.getByRole('button', { name: 'View screenshot' }));
  expect(await screen.findByRole('img')).toHaveAttribute('src', 'blob:admin-screenshot');
  fireEvent.click(screen.getByRole('button', { name: 'Refresh capabilities' }));
  await waitFor(() => expect(screen.queryByText(ticket.title)).toBeNull());
  expect(screen.queryByRole('img')).toBeNull();
  expect(revoke).toHaveBeenCalledWith('blob:admin-screenshot');
  await waitFor(() =>
    expect(
      scope().client.getQueryData(
        accountQueryKey(0, supportDetailQueryKey(owner, 'admin', { id: ticketId, page: 1 })),
      ),
    ).toBeUndefined(),
  );
  expect(scope().client.getQueryData(userKey)).toMatchObject({ data: { items: [ticket] } });
  expect(fetcher).toHaveBeenCalledTimes(2);
});

test('disabled support never fetches tickets or resurrects their SSR data when another write invalidates them', async () => {
  const fetcher = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', fetcher);
  const { Provider, scope } = supportHarness();
  const boot = bootstrapInitial({
    ok: true,
    data: { ...bootstrap, capabilities: { enabled: false } },
  });
  render(
    <Provider>
      <SupportDetailPage
        bootstrap={boot}
        initial={detailInitial({ ok: true, data: conversation })}
        id={ticketId}
        actions={actions()}
      />
    </Provider>,
  );
  expect(screen.queryByText(ticket.title)).toBeNull();
  await act(async () => {
    await invalidateSupport(scope(), ticketId);
  });
  expect(fetcher).not.toHaveBeenCalled();
  expect(
    JSON.stringify(
      scope()
        .client.getQueryCache()
        .getAll()
        .map((query) => query.state.data),
    ),
  ).not.toContain(ticket.title);
});

test('a late creation callback cannot navigate, notify or invalidate after the query identity changes', async () => {
  const origin = window.location.href;
  const operation =
    Promise.withResolvers<Awaited<ReturnType<ReturnType<typeof actions>['create']>>>();
  const port = actions();
  vi.mocked(port.create).mockReturnValue(operation.promise);
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValue(Response.json({ ok: true, data: bootstrap }));
  vi.stubGlobal('fetch', fetcher);
  const { Provider, source, scope } = supportHarness();
  render(
    <Provider>
      <SupportNewPage bootstrap={bootstrapInitial({ ok: true, data: bootstrap })} actions={port} />
    </Provider>,
  );
  await waitFor(() => expect(screen.getByRole('button', { name: 'Submit ticket' })).toBeEnabled());
  fireEvent.change(screen.getByLabelText('Subject'), { target: { value: 'Original owner only' } });
  fireEvent.change(screen.getByLabelText('Description'), {
    target: { value: 'Keep this original submission isolated from the next account.' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Submit ticket' }));
  expect(port.create).toHaveBeenCalledOnce();
  act(() => source.change({ status: 'authenticated', owner: { ...owner, id: '99' }, revision: 1 }));
  const newKey = accountQueryKey(
    scope().epoch,
    supportListQueryKey({ ...owner, id: '99' }, 'user'),
  );
  scope().client.setQueryData(newKey, { marker: 'new account' });
  await act(async () => {
    operation.resolve({ ok: true, data: mutation });
    await operation.promise;
  });
  expect(window.location.href).toBe(origin);
  expect(screen.queryByText('Reply sent.')).toBeNull();
  expect(scope().client.getQueryState(newKey)?.isInvalidated).toBe(false);
});

test('successful replies remain successful if the authoritative refresh fails and never ask to resend the accepted intent', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockImplementation(() =>
      Promise.resolve(Response.json({ ok: false, error: { kind: 'network' } }, { status: 503 })),
    );
  vi.stubGlobal('fetch', fetcher);
  const port = actions();
  const { Provider } = supportHarness();
  render(
    <Provider>
      <SupportDetailPage
        bootstrap={bootstrapInitial({ ok: true, data: bootstrap })}
        initial={detailInitial({ ok: true, data: conversation })}
        id={ticketId}
        actions={port}
      />
    </Provider>,
  );
  await waitFor(() => expect(screen.getByRole('button', { name: 'Send reply' })).toBeEnabled());
  fireEvent.change(screen.getByRole('textbox', { name: 'Reply' }), {
    target: { value: 'Accept this reply exactly once.' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Send reply' }));
  await screen.findByText('Reply sent.');
  await screen.findByText(/Support could not be reached/);
  expect(port.reply).toHaveBeenCalledOnce();
  expect(screen.queryByRole('button', { name: 'Retry original submission' })).toBeNull();
  expect(screen.getByRole('textbox', { name: 'Reply' })).toHaveValue('');
  expect(screen.getByText(ticket.title)).toBeVisible();
});

test('status permission denial immediately conceals cached content even when no follow-up read can succeed', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockImplementation(() =>
      Promise.resolve(Response.json({ ok: false, error: { kind: 'network' } }, { status: 503 })),
    );
  vi.stubGlobal('fetch', fetcher);
  const port = actions();
  vi.mocked(port.status).mockResolvedValue({
    ok: false,
    error: { kind: 'forbidden', httpStatus: 403 },
  });
  const { Provider } = supportHarness();
  render(
    <Provider>
      <SupportDetailPage
        bootstrap={bootstrapInitial({ ok: true, data: bootstrap })}
        initial={detailInitial({ ok: true, data: conversation })}
        id={ticketId}
        actions={port}
      />
    </Provider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Close ticket' }));
  fireEvent.click(
    within(screen.getByRole('dialog', { name: 'Close ticket' })).getByRole('button', {
      name: 'Close ticket',
    }),
  );
  await waitFor(() => expect(screen.queryByText(ticket.title)).toBeNull());
  expect(screen.queryByRole('textbox', { name: 'Reply' })).toBeNull();
  expect(fetcher).not.toHaveBeenCalled();
});

test('account replacement aborts pending support reads and cannot receive the late prior account page', async () => {
  const old = Promise.withResolvers<Response>();
  const fetcher = vi
    .fn<typeof fetch>()
    .mockReturnValueOnce(old.promise)
    .mockResolvedValueOnce(
      Response.json({
        ok: true,
        data: {
          items: [{ ...ticket, title: 'New owner ticket', user_id: '99' }],
          total: 1,
          page: 1,
          size: 20,
        },
      }),
    );
  vi.stubGlobal('fetch', fetcher);
  const { Provider, source, scope } = supportHarness();
  const view = renderHook(() => useSupportList('user', { page: 1, size: 20 }), {
    wrapper: Provider,
  });
  await waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
  act(() => source.change({ status: 'authenticated', owner: { ...owner, id: '99' }, revision: 1 }));
  expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
  await waitFor(() => expect(view.result.current.data?.items[0].title).toBe('New owner ticket'));
  await act(async () => {
    old.resolve(
      Response.json({ ok: true, data: { items: [ticket], total: 1, page: 1, size: 20 } }),
    );
    await old.promise;
  });
  expect(
    JSON.stringify(
      scope()
        .client.getQueryCache()
        .getAll()
        .map((query) => query.state.data),
    ),
  ).not.toContain(ticket.title);
  expect(view.result.current.data?.items[0].title).toBe('New owner ticket');
});

test('offline support commands report failure before creating an intent or sending a mutation', async () => {
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  const port = actions();
  const { Provider } = supportHarness();
  render(
    <Provider>
      <SupportNewPage bootstrap={bootstrapInitial({ ok: true, data: bootstrap })} actions={port} />
    </Provider>,
  );
  await waitFor(() => expect(screen.getByRole('button', { name: 'Submit ticket' })).toBeEnabled());
  fireEvent.change(screen.getByLabelText('Subject'), { target: { value: 'Offline draft' } });
  fireEvent.change(screen.getByLabelText('Description'), {
    target: { value: 'Do not queue this support command for a later online event.' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Submit ticket' }));
  await screen.findByText(/Support could not be reached/);
  expect(port.create).not.toHaveBeenCalled();
  expect(sessionStorage.length).toBe(0);
  expect(screen.queryByRole('button', { name: 'Retry original submission' })).toBeNull();
  online.mockRestore();
});

test('a status confirmation cannot restart reading after support was disabled during the pending command', async () => {
  const operation =
    Promise.withResolvers<Awaited<ReturnType<ReturnType<typeof actions>['status']>>>();
  const port = actions();
  vi.mocked(port.status).mockReturnValue(operation.promise);
  const fetcher = vi
    .fn<typeof fetch>()
    .mockImplementation(() =>
      Promise.resolve(
        Response.json({ ok: true, data: { canManage: false, capabilities: { enabled: false } } }),
      ),
    );
  vi.stubGlobal('fetch', fetcher);
  const { Provider, scope } = supportHarness();
  const boot = bootstrapInitial({ ok: true, data: bootstrap });
  render(
    <Provider>
      <BootstrapRefresh initial={boot} />
      <SupportDetailPage
        bootstrap={boot}
        initial={detailInitial({ ok: true, data: conversation })}
        id={ticketId}
        actions={port}
      />
    </Provider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Close ticket' }));
  fireEvent.click(
    within(screen.getByRole('dialog', { name: 'Close ticket' })).getByRole('button', {
      name: 'Close ticket',
    }),
  );
  expect(port.status).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: 'Refresh capabilities' }));
  await waitFor(() => expect(screen.queryByText(ticket.title)).toBeNull());
  await act(async () => {
    operation.resolve({ ok: true, data: { ...ticket, status: 'closed', version: 5 } });
    await operation.promise;
  });
  expect(fetcher).toHaveBeenCalledOnce();
  expect(
    JSON.stringify(
      scope()
        .client.getQueryCache()
        .getAll()
        .map((query) => query.state.data),
    ),
  ).not.toContain(ticket.title);
});

test('an offline first support read reports its paused state and resumes once without an endless loading control', async () => {
  onlineManager.setOnline(false);
  const fetcher = vi
    .fn<typeof fetch>()
    .mockImplementation(() =>
      Promise.resolve(
        Response.json({ ok: true, data: { items: [ticket], total: 1, page: 1, size: 20 } }),
      ),
    );
  vi.stubGlobal('fetch', fetcher);
  const { Provider } = supportHarness();
  render(
    <Provider>
      <SupportListPage bootstrap={bootstrapInitial({ ok: true, data: bootstrap })} />
    </Provider>,
  );
  expect(screen.getByRole('status')).toHaveTextContent(/Support could not be reached/);
  expect(screen.getByRole('button', { name: 'Refresh' })).toHaveAttribute('aria-busy', 'false');
  expect(fetcher).not.toHaveBeenCalled();
  act(() => onlineManager.setOnline(true));
  expect(await screen.findByRole('link', { name: ticket.title })).toBeVisible();
  expect(fetcher).toHaveBeenCalledOnce();
});
