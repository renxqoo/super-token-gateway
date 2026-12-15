import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { focusManager } from '@tanstack/react-query';
import { SupportDetailPage } from '../../../../../modules/console/support';
import {
  actions,
  bootstrap,
  bootstrapInitial,
  conversation,
  detailInitial,
  owner,
  supportHarness,
  ticket,
  ticketId,
} from '../../../../../modules/console/support/testing';
import { runNextAuthenticatedRequest } from '../../../../../modules/auth/server';
import { changeSupportStatus } from '../../../../_actions/support';
import { GET as detail } from '../tickets/[id]/route';

vi.mock('next/headers', () => ({
  headers: () => Promise.resolve(new Headers({ Origin: 'https://oneaster.test' })),
}));
vi.mock('../../../../../modules/auth/server', () => ({
  readAuthConfig: () => ({ ok: true, data: { appOrigin: 'https://oneaster.test' } }),
  runNextAuthenticatedRequest: vi.fn(),
}));
vi.mock('../../../../../modules/console/account', () => ({
  useConsoleAccount: () => owner,
  useConsoleErrorRecovery: () => {},
}));
vi.mock('../../../../../lib/navigation', () => ({
  Link: (props: React.ComponentProps<'a'>) => <a {...props} />,
}));
const access = {
  user: { ...owner, username: 'reader', displayName: 'Reader' },
  accessToken: 'private-access',
  upstreamUrl: 'https://core.example',
  timeoutMs: 1000,
};
beforeEach(() => {
  sessionStorage.clear();
  vi.mocked(runNextAuthenticatedRequest).mockImplementation((operation) => operation(access));
});
afterEach(() => {
  vi.unstubAllGlobals();
  focusManager.setFocused(undefined);
});

test('a user status command crosses the real Action, Query and GET Handler without replaying the accepted mutation', async () => {
  let current = ticket;
  const bff: string[] = [];
  const core: RequestInit[] = [];
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : input.toString();
    if (url.startsWith('/api/console/support/')) {
      bff.push(url);
      return detail(new Request(`https://oneaster.test${url}`, init), {
        params: Promise.resolve({ id: ticketId }),
      });
    }
    core.push(init ?? {});
    if (init?.method === 'PATCH') {
      expect(JSON.parse(typeof init.body === 'string' ? init.body : '')).toEqual({
        status: 'closed',
        version: 4,
      });
      current = { ...ticket, status: 'closed', version: 5 };
    }
    return Response.json({
      success: true,
      data: url.endsWith('/messages?page=1&size=20') ? conversation.messages : current,
    });
  });
  vi.stubGlobal('fetch', fetcher);
  const port = actions();
  port.status = changeSupportStatus.bind(null, { owner, mode: 'user' });
  const { Provider } = supportHarness();
  render(
    <Provider>
      <SupportDetailPage
        bootstrap={bootstrapInitial({ ok: true, data: bootstrap })}
        initial={detailInitial({ ok: true, data: conversation })}
        actions={port}
        id={ticketId}
      />
    </Provider>,
  );
  expect(fetcher).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Close ticket' }));
  fireEvent.click(
    within(screen.getByRole('dialog', { name: 'Close ticket' })).getByRole('button', {
      name: 'Close ticket',
    }),
  );
  await screen.findByRole('button', { name: 'Reopen ticket' });
  expect(screen.getByRole('button', { name: 'Send reply' })).toBeDisabled();
  expect(bff).toEqual([`/api/console/support/tickets/${ticketId}?mode=user&page=1`]);
  expect(core.filter((request) => request.method === 'PATCH')).toHaveLength(1);
  expect(core.filter((request) => request.method === 'GET')).toHaveLength(2);
  expect(
    new Headers(core.find((request) => request.method === 'PATCH')?.headers).get('Origin'),
  ).toBe('https://oneaster.test');
  for (const request of core.filter((value) => value.method === 'GET'))
    expect(new Headers(request.headers).get('Origin')).toBeNull();
});

test.each([false, true])(
  'a partial admin conversation denial conceals cached content even if ticket metadata also fails (network=%s)',
  async (metadataFails) => {
    let bffReads = 0;
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
      const path = input instanceof Request ? input.url : input.toString();
      if (path.startsWith('/api/console/support/')) {
        bffReads++;
        return detail(new Request(`https://oneaster.test${path}`, init), {
          params: Promise.resolve({ id: ticketId }),
        });
      }
      expect(path).toContain('/oneaster/v1/admin/support/tickets/');
      if (path.includes('/messages'))
        return Response.json(
          { error: { code: 'support_forbidden', message: 'Denied by Core' } },
          { status: 403 },
        );
      return metadataFails
        ? Response.json(
            {
              error: {
                code: 'temporarily_unavailable',
                message: 'Metadata temporarily unavailable',
              },
            },
            { status: 503 },
          )
        : Response.json({ success: true, data: ticket });
    });
    vi.stubGlobal('fetch', fetcher);
    const { Provider, scope } = supportHarness();
    render(
      <Provider>
        <SupportDetailPage
          bootstrap={bootstrapInitial({ ok: true, data: { ...bootstrap, canManage: true } })}
          initial={detailInitial({ ok: true, data: conversation }, 'admin')}
          actions={actions()}
          mode="admin"
          id={ticketId}
        />
      </Provider>,
    );
    expect(screen.getByText(conversation.messages.items[0].content)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(screen.queryByText(ticket.title)).toBeNull());
    expect(screen.queryByRole('textbox', { name: 'Reply' })).toBeNull();
    expect(bffReads).toBe(1);
    expect(
      JSON.stringify(
        scope()
          .client.getQueryCache()
          .getAll()
          .map((query) => query.state.data),
      ),
    ).not.toContain(conversation.messages.items[0].content);
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
      window.dispatchEvent(new Event('online'));
    });
    expect(bffReads).toBe(1);
  },
);
