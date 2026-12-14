import { AuthAccountQueryProvider } from '../../../../modules/auth/account-query-provider';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { ReactNode } from 'react';
import { AuthProvider, type AuthResult, type AuthSession } from '../../../../modules/auth';
import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import { useAccountQueryScope } from '../../../../lib/query';
import {
  useConsoleQuery,
  type ConsoleQueryInitial,
} from '../../../../modules/console/account/query';
import {
  CoreKeysPage,
  type KeysActions,
  type KeysPageData,
} from '../../../../modules/console/keys';
import { ConsoleAuthBoundary } from '../console-auth-boundary';
import Keys from '../keys/page';

const read = vi.hoisted(() => vi.fn());
const navigation = vi.hoisted(() => ({
  refresh: vi.fn(),
  replace: vi.fn(),
  pathname: '/console/keys',
  search: new URLSearchParams(),
}));
vi.mock('../../../../modules/auth/server', () => ({ readNextAuthSnapshot: read }));
vi.mock('../../../_actions/console', () => ({
  createKey: vi.fn(),
  updateKey: vi.fn(),
  revokeKey: vi.fn(),
  setKeyEnabled: vi.fn(),
}));
vi.mock('../../../../modules/console/keys/server', () => ({
  readPublicApiOrigin: () => null,
  readKeys: (owner: { id: string; issuer?: string }) =>
    Promise.resolve({
      owner,
      result: { ok: true, data: { items: [], total: '0', page: 1, size: 20 } },
      dataUpdatedAt: Date.now(),
    }),
}));
vi.mock('../../../../lib/navigation', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useRouter: () => navigation,
  usePathname: () => navigation.pathname,
}));
vi.mock('next/navigation', () => ({
  useRouter: () => navigation,
  usePathname: () => navigation.pathname,
  useSearchParams: () => navigation.search,
}));

const session: AuthSession = {
  user: {
    id: '42',
    username: 'alice',
    displayName: 'Alice',
    issuer: '075dedd0-b99c-47a2-80fd-e4d8cda7211e',
  },
  accessExpiresAt: Date.now() + 3600000,
  sessionExpiresAt: Date.now() + 3600000,
};
const restore = vi.fn<() => Promise<AuthResult<AuthSession | null>>>();
const readResource = vi.fn<() => Promise<string>>();
const locks = Object.getOwnPropertyDescriptor(navigator, 'locks');

beforeEach(() => {
  vi.stubGlobal(
    'BroadcastChannel',
    vi.fn(function createChannel() {
      return { addEventListener: vi.fn(), close: vi.fn(), postMessage: vi.fn() };
    }),
  );
  restore.mockReset().mockResolvedValue({ ok: true, data: session });
  readResource.mockReset().mockResolvedValue('Recovered resource');
  navigation.refresh.mockReset();
  navigation.replace.mockReset();
  read.mockReset().mockResolvedValue({ status: 'authenticated', session });
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: { request: (_name: string, _options: unknown, task: () => Promise<unknown>) => task() },
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  if (locks) Object.defineProperty(navigator, 'locks', locks);
  else Reflect.deleteProperty(navigator, 'locks');
});

function Shell({
  children,
  owner = session.user,
}: {
  children: ReactNode;
  owner?: AuthSession['user'];
}) {
  return (
    <ConsoleTestProvider>
      <AuthProvider
        initialSnapshot={{ status: 'authenticated', session }}
        actions={{ restore, login: vi.fn(), logout: vi.fn() }}
      >
        <AuthAccountQueryProvider>
          <ConsoleAuthBoundary ownerId={owner.id} ownerIssuer={owner.issuer}>
            {children}
          </ConsoleAuthBoundary>
        </AuthAccountQueryProvider>
      </AuthProvider>
    </ConsoleTestProvider>
  );
}

function Resource({ initial }: { initial: ConsoleQueryInitial<string> }) {
  const scope = useAccountQueryScope();
  const resource = useConsoleQuery({
    queryKey: ['account', scope.owner?.issuer, scope.owner?.id, 'navigation-recovery'],
    queryFn: readResource,
    initial,
    staleTime: Infinity,
  });
  return resource.error ? <p role="alert">Resource failure</p> : <p>{resource.data}</p>;
}

test('cached authenticated layout recovers an anonymous page navigation instead of leaving main empty', async () => {
  const view = render(<Shell>{await Keys()}</Shell>);
  expect(screen.getByRole('button', { name: 'Create API key' })).toBeVisible();
  read.mockResolvedValue({ status: 'anonymous' });
  restore.mockResolvedValue({ ok: true, data: null });
  view.rerender(<Shell>{await Keys()}</Shell>);
  await waitFor(() => expect(restore).toHaveBeenCalledOnce());
  await waitFor(() =>
    expect(navigation.replace).toHaveBeenCalledWith('/login?next=%2Fconsole%2Fkeys'),
  );
  expect(screen.queryByRole('button', { name: 'Create API key' })).not.toBeInTheDocument();
});

test('cached layout shows a retryable unavailable state when the next server page cannot authenticate', async () => {
  const view = render(<Shell>{await Keys()}</Shell>);
  read.mockResolvedValue({ status: 'unavailable', error: { kind: 'network' } });
  restore.mockResolvedValue({ ok: false, error: { kind: 'network' } });
  view.rerender(<Shell>{await Keys()}</Shell>);
  expect(await screen.findByRole('alert', { name: /Unable to connect/ })).toHaveTextContent(
    'Unable to connect',
  );
  expect(screen.getByRole('button', { name: 'Try again' })).toBeVisible();
  expect(restore).toHaveBeenCalledOnce();
  expect(navigation.refresh).not.toHaveBeenCalled();
});

test('same-account page recovery waits for refreshed RSC without repeating restoration after child remount', async () => {
  const view = render(<Shell>{await Keys()}</Shell>);
  read.mockResolvedValue({ status: 'unavailable', error: { kind: 'network' } });
  const failedPage = await Keys();
  view.rerender(<Shell>{failedPage}</Shell>);
  await waitFor(() => expect(navigation.refresh).toHaveBeenCalledOnce());
  view.rerender(<Shell>{failedPage}</Shell>);
  await waitFor(() => expect(restore).toHaveBeenCalledOnce());
  expect(navigation.refresh).toHaveBeenCalledOnce();
  read.mockResolvedValue({ status: 'authenticated', session });
  view.rerender(<Shell>{await Keys()}</Shell>);
  expect(screen.getByRole('button', { name: 'Create API key' })).toBeVisible();
});

test('a terminal initial resource error is recovered once while the same server payload is remounted', async () => {
  const initial: ConsoleQueryInitial<string> = {
    owner: session.user,
    result: { ok: false, error: { kind: 'unauthenticated' } },
    dataUpdatedAt: Date.now(),
  };
  const view = render(
    <Shell>
      <Resource key="initial" initial={initial} />
    </Shell>,
  );
  await waitFor(() => expect(navigation.refresh).toHaveBeenCalledOnce());
  view.rerender(
    <Shell>
      <Resource key="remounted" initial={initial} />
    </Shell>,
  );
  await waitFor(() => expect(restore).toHaveBeenCalledOnce());
  expect(navigation.refresh).toHaveBeenCalledOnce();
});

test('an owner change returned by recovery hides old content and requests one server refresh', async () => {
  restore.mockResolvedValue({
    ok: true,
    data: {
      ...session,
      user: {
        id: '99',
        username: 'bob',
        displayName: 'Bob',
        issuer: '075dedd0-b99c-47a2-80fd-e4d8cda7211f',
      },
    },
  });
  render(
    <Shell>
      <Resource
        initial={{
          owner: session.user,
          result: { ok: false, error: { kind: 'session-changed' } },
          dataUpdatedAt: Date.now(),
        }}
      />
    </Shell>,
  );
  await waitFor(() => expect(navigation.refresh).toHaveBeenCalledOnce());
  expect(restore).toHaveBeenCalledOnce();
  expect(screen.queryByText('Resource failure')).not.toBeInTheDocument();
  expect(screen.getByRole('status')).toBeVisible();
});

const keyPage: AuthResult<KeysPageData> = {
  ok: true,
  data: {
    page: 1,
    size: 20,
    total: '1',
    items: [
      {
        id: '1',
        name: 'Production',
        maskedKey: 'sk-abCD**********wXYZ',
        enabled: true,
        createdAt: '2026-10-23T00:00:00Z',
        expiresAt: '2027-01-01T00:00:00Z',
        revokedAt: null,
        budgetMicro: '10000',
        spentMicro: '0',
        reservedMicro: '0',
        models: ['test/model'],
        status: 'active',
      },
    ],
  },
};
function keysActions(): KeysActions {
  return {
    create: vi.fn().mockResolvedValue({ ok: false, error: { kind: 'unauthenticated' } }),
    update: vi.fn().mockResolvedValue({ ok: false, error: { kind: 'unauthenticated' } }),
    revoke: vi.fn().mockResolvedValue({ ok: false, error: { kind: 'session-changed' } }),
    setEnabled: vi.fn().mockResolvedValue({ ok: false, error: { kind: 'unauthenticated' } }),
  };
}

test.each(['list', 'create', 'revoke', 'toggle', 'models'] as const)(
  'terminal key %s failure unmounts private dialogs before restoration completes',
  async (command) => {
    const pending = Promise.withResolvers<AuthResult<AuthSession | null>>();
    restore.mockReturnValue(pending.promise);
    const port = keysActions();
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation((url) => {
        const path = url instanceof Request ? url.url : url.toString();
        if (path === '/api/console/key-models' && command !== 'models')
          return Promise.resolve(
            Response.json({ ok: true, data: [{ id: 'test/model', available: true }] }),
          );
        return Promise.resolve(
          Response.json({ ok: false, error: { kind: 'unauthenticated' } }, { status: 401 }),
        );
      }),
    );
    render(
      <Shell>
        <CoreKeysPage
          initial={{ owner: session.user, result: keyPage, dataUpdatedAt: Date.now() }}
          actions={port}
          apiOrigin={null}
        />
      </Shell>,
    );
    if (command === 'revoke') {
      fireEvent.click(screen.getByRole('button', { name: 'Revoke Production' }));
      const dialog = await screen.findByRole('dialog');
      fireEvent.click(within(dialog).getByRole('button', { name: 'Revoke key' }));
    } else if (command === 'toggle') {
      fireEvent.click(screen.getByRole('switch', { name: 'Disable Production' }));
    } else {
      fireEvent.click(screen.getByRole('button', { name: 'Create API key' }));
      const dialog = await screen.findByRole('dialog');
      if (command === 'models')
        fireEvent.click(within(dialog).getByRole('button', { name: /^Specific models/ }));
      else if (command === 'create') {
        fireEvent.change(within(dialog).getByLabelText('Key name'), {
          target: { value: 'Project' },
        });
        fireEvent.click(within(dialog).getByRole('button', { name: /^Specific models/ }));
        fireEvent.click(await within(dialog).findByRole('checkbox', { name: 'test/model' }));
        fireEvent.click(within(dialog).getByRole('button', { name: 'Create API key' }));
      } else {
        fireEvent.keyDown(document, { key: 'Escape' });
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
        fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
      }
    }
    await waitFor(() => expect(restore).toHaveBeenCalledOnce());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toBeVisible();
    expect(navigation.refresh).not.toHaveBeenCalled();
  },
);

test('a new server owner cannot mount private page data under a cached layout for the previous client owner', async () => {
  const next = {
    ...session,
    user: {
      id: '99',
      username: 'bob',
      displayName: 'Bob',
      issuer: '075dedd0-b99c-47a2-80fd-e4d8cda7211f',
    },
  };
  const pending = Promise.withResolvers<AuthResult<AuthSession | null>>();
  const view = render(
    <Shell>
      <p>Previous owner page</p>
    </Shell>,
  );
  read.mockResolvedValue({ status: 'authenticated', session: next });
  restore.mockReturnValue(pending.promise);
  const nextPage = await Keys();
  view.rerender(<Shell>{nextPage}</Shell>);
  expect(screen.queryByRole('button', { name: 'Create API key' })).not.toBeInTheDocument();
  await waitFor(() => expect(restore).toHaveBeenCalledOnce());
  await act(async () => {
    pending.resolve({ ok: true, data: next });
    await pending.promise;
  });
  await waitFor(() => expect(navigation.refresh).toHaveBeenCalledOnce());
  expect(screen.queryByRole('button', { name: 'Create API key' })).not.toBeInTheDocument();
  view.rerender(<Shell owner={next.user}>{nextPage}</Shell>);
  expect(screen.getByRole('button', { name: 'Create API key' })).toBeVisible();
  expect(restore).toHaveBeenCalledOnce();
});
