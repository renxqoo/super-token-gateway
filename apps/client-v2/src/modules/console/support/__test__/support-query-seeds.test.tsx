import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { accountQueryKey } from '../../../../lib/query';
import { useSupportBootstrap, supportDetailQueryKey } from '../query';
import { SupportDetailPage, SupportListPage } from '../index';
import { supportHarness } from '../testing/query-harness';
import {
  actions,
  bootstrap,
  bootstrapInitial,
  conversation,
  detailInitial,
  listInitial,
  owner,
  identitySource,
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
  sessionStorage.clear();
});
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
test.each(['user', 'admin'] as const)(
  'restoring %s support access requires a new authorized detail read and rejects unseen late SSR after child removal',
  async (mode) => {
    const authorized = Promise.withResolvers<Response>();
    let bootstrapReads = 0;
    let ticketReads = 0;
    const afterRemoval = Promise.withResolvers<Response>();
    const fetcher = vi.fn<typeof fetch>().mockImplementation((input) => {
      const path = input instanceof Request ? input.url : input.toString();
      if (path.endsWith('/bootstrap')) {
        bootstrapReads++;
        return Promise.resolve(
          Response.json({
            ok: true,
            data:
              mode === 'admin'
                ? { ...bootstrap, canManage: bootstrapReads > 1 }
                : {
                    ...bootstrap,
                    capabilities: bootstrapReads > 1 ? bootstrap.capabilities : { enabled: false },
                  },
          }),
        );
      }
      ticketReads++;
      return ticketReads === 1 ? authorized.promise : afterRemoval.promise;
    });
    vi.stubGlobal('fetch', fetcher);
    const { Provider, scope } = supportHarness();
    const boot = bootstrapInitial({ ok: true, data: { ...bootstrap, canManage: true } });
    const view = render(
      <Provider>
        <BootstrapRefresh initial={boot} />
        <SupportDetailPage
          bootstrap={boot}
          initial={detailInitial({ ok: true, data: conversation }, mode)}
          id={ticketId}
          mode={mode}
          actions={actions()}
        />
      </Provider>,
    );
    expect(screen.getByText(ticket.title)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh capabilities' }));
    await waitFor(() => expect(screen.queryByText(ticket.title)).toBeNull());
    expect(fetcher).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(3));
    expect(screen.queryByText(ticket.title)).toBeNull();
    await act(async () => {
      authorized.resolve(
        Response.json({
          ok: true,
          data: { ...conversation, ticket: { ...ticket, title: 'Freshly reauthorized' } },
        }),
      );
      await authorized.promise;
    });
    expect(await screen.findByText('Freshly reauthorized')).toBeVisible();
    act(() =>
      scope().client.removeQueries({
        queryKey: accountQueryKey(0, supportDetailQueryKey(owner, mode, { id: ticketId })),
      }),
    );
    view.rerender(
      <Provider>
        <BootstrapRefresh initial={boot} />
        <SupportDetailPage
          key="late-consumer"
          bootstrap={boot}
          initial={detailInitial(
            {
              ok: true,
              data: {
                ...conversation,
                ticket: { ...ticket, title: 'Unseen late SSR private ticket' },
              },
            },
            mode,
          )}
          id={ticketId}
          mode={mode}
          actions={actions()}
        />
      </Provider>,
    );
    expect(screen.queryByText('Unseen late SSR private ticket')).toBeNull();
    await waitFor(() => expect(ticketReads).toBe(2));
    await act(async () => {
      afterRemoval.resolve(
        Response.json({
          ok: true,
          data: { ...conversation, ticket: { ...ticket, title: 'Verified after removal' } },
        }),
      );
      await afterRemoval.promise;
    });
    expect(await screen.findByText('Verified after removal')).toBeVisible();
  },
);

test('observing management denial still allows unseen user SSR data to hydrate without a BFF read', async () => {
  const fetcher = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', fetcher);
  const { Provider } = supportHarness();
  const boot = bootstrapInitial({ ok: true, data: bootstrap });
  const view = render(
    <Provider>
      <SupportDetailPage bootstrap={boot} mode="admin" id={ticketId} actions={actions()} />
    </Provider>,
  );
  await screen.findByRole('alert');
  const initial = listInitial({
    ok: true,
    data: {
      items: [{ ...ticket, title: 'Authorized unseen user SSR' }],
      total: 1,
      page: 1,
      size: 20,
    },
  });
  view.rerender(
    <Provider>
      <SupportListPage bootstrap={boot} initial={initial} />
    </Provider>,
  );
  expect(screen.getByRole('link', { name: 'Authorized unseen user SSR' })).toBeVisible();
  expect(fetcher).not.toHaveBeenCalled();
});

test('a bootstrap Origin denial preserves already authorized conversations and their SSR eligibility', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockImplementation(() =>
      Promise.resolve(
        Response.json(
          { ok: false, error: { kind: 'forbidden', upstreamCode: 'origin_denied' } },
          { status: 403 },
        ),
      ),
    );
  vi.stubGlobal('fetch', fetcher);
  const { Provider, scope } = supportHarness();
  const boot = bootstrapInitial({ ok: true, data: { ...bootstrap, canManage: true } });
  render(
    <Provider>
      <BootstrapRefresh initial={boot} />
      <SupportDetailPage
        bootstrap={boot}
        initial={detailInitial({ ok: true, data: conversation }, 'admin')}
        id={ticketId}
        mode="admin"
        actions={actions()}
      />
    </Provider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Refresh capabilities' }));
  await screen.findByRole('alert');
  expect(screen.getByText(ticket.title)).toBeVisible();
  expect(
    scope().client.getQueryData(
      accountQueryKey(0, supportDetailQueryKey(owner, 'admin', { id: ticketId, page: 1 })),
    ),
  ).toMatchObject({ data: { ticket } });
  expect(fetcher).toHaveBeenCalledOnce();
});

test('initial restoring identity does not revoke support SSR eligibility before bootstrap is confirmed', async () => {
  const source = identitySource();
  source.change({ status: 'restoring', revision: 0 });
  const fetcher = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', fetcher);
  const { Provider } = supportHarness(source);
  render(
    <Provider>
      <SupportDetailPage
        bootstrap={bootstrapInitial({ ok: true, data: bootstrap })}
        initial={detailInitial({ ok: true, data: conversation })}
        id={ticketId}
        actions={actions()}
      />
    </Provider>,
  );
  expect(screen.queryByText(ticket.title)).toBeNull();
  act(() => source.change({ status: 'authenticated', owner, revision: 0 }));
  expect(await screen.findByText(ticket.title)).toBeVisible();
  expect(fetcher).not.toHaveBeenCalled();
});

test('switching from an admin filtered list to user mode resets the input scope and does not issue an invalid user_id read', async () => {
  const fetcher = vi.fn<typeof fetch>().mockImplementation(() =>
    Promise.resolve(
      Response.json({
        ok: true,
        data: {
          items: [{ ...ticket, title: 'Filtered admin ticket' }],
          total: 1,
          page: 1,
          size: 20,
        },
      }),
    ),
  );
  vi.stubGlobal('fetch', fetcher);
  const { Provider } = supportHarness();
  const boot = bootstrapInitial({ ok: true, data: { ...bootstrap, canManage: true } });
  const admin = listInitial(
    { ok: true, data: { items: [ticket], total: 1, page: 1, size: 20 } },
    'admin',
  );
  const view = render(
    <Provider>
      <SupportListPage mode="admin" bootstrap={boot} initial={admin} />
    </Provider>,
  );
  fireEvent.change(screen.getByLabelText('User ID'), { target: { value: '6' } });
  fireEvent.click(screen.getByRole('button', { name: 'Apply filter' }));
  await screen.findByRole('link', { name: 'Filtered admin ticket' });
  const user = listInitial({
    ok: true,
    data: { items: [{ ...ticket, title: 'Unfiltered user ticket' }], total: 1, page: 1, size: 20 },
  });
  view.rerender(
    <Provider>
      <SupportListPage mode="user" bootstrap={boot} initial={user} />
    </Provider>,
  );
  expect(screen.getByRole('link', { name: 'Unfiltered user ticket' })).toBeVisible();
  expect(screen.queryByLabelText('User ID')).toBeNull();
  expect(fetcher).toHaveBeenCalledOnce();
});
