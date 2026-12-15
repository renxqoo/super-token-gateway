import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { Dialog } from '../../../../components/ui/dialog';
import type * as AuthModule from '../../../../modules/auth';
import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import { useAuth, type AuthSnapshot, type AuthView } from '../../../../modules/auth';
import { ConsoleAuthBoundary } from '../console-auth-boundary';

afterEach(() => vi.unstubAllGlobals());

const navigation = vi.hoisted(() => ({
  replace: vi.fn(),
  refresh: vi.fn(),
  pathname: '/console/usage',
  search: new URLSearchParams(),
}));
vi.mock('../../../../lib/navigation', () => ({
  useRouter: () => navigation,
  usePathname: () => navigation.pathname,
}));
vi.mock('next/navigation', () => ({
  useRouter: () => navigation,
  usePathname: () => navigation.pathname,
  useSearchParams: () => navigation.search,
}));
vi.mock('../../../../modules/auth', async (importOriginal) => {
  const original = await importOriginal<typeof AuthModule>();
  return { ...original, useAuth: vi.fn() };
});

const session = {
  user: { id: '42', username: 'alice', displayName: 'Alice' },
  accessExpiresAt: 100000,
  sessionExpiresAt: 200000,
};

function createAuthView(snapshot: AuthSnapshot = { status: 'authenticated', session }): AuthView {
  return {
    isLogin: snapshot.status === 'authenticated',
    status: snapshot.status,
    user: snapshot.status === 'authenticated' ? snapshot.session.user : null,
    error: snapshot.status === 'unavailable' ? snapshot.error : null,
    revision: 0,
    registeredUsername: '',
    sessionOrigin: 'initial',
    restore: vi.fn().mockResolvedValue({ ok: true, data: session }),
    login: vi.fn().mockResolvedValue({ ok: true, data: session }),
    logout: vi.fn().mockResolvedValue({ ok: true, data: null }),
    rememberRegistration: vi.fn(),
  };
}

beforeEach(() => {
  navigation.replace.mockReset();
  navigation.refresh.mockReset();
  navigation.pathname = '/console/usage';
  navigation.search = new URLSearchParams();
  vi.mocked(useAuth).mockReturnValue(createAuthView());
});

test.each([
  ['/console/usage', 'range=30', '/login?next=%2Fconsole%2Fusage%3Frange%3D30'],
  ['//attacker.example', '', '/login?next=%2Fconsole'],
])(
  'anonymous console access at %s redirects through a sanitized login target',
  (pathname, search, target) => {
    navigation.pathname = pathname;
    navigation.search = new URLSearchParams(search);
    vi.mocked(useAuth).mockReturnValue(createAuthView({ status: 'anonymous' }));
    render(
      <ConsoleTestProvider>
        <ConsoleAuthBoundary>
          <p>Private account</p>
        </ConsoleAuthBoundary>
      </ConsoleTestProvider>,
    );
    expect(navigation.replace).toHaveBeenCalledExactlyOnceWith(target);
    expect(screen.queryByText('Private account')).not.toBeInTheDocument();
  },
);

test.each<AuthSnapshot>([
  { status: 'restoring' },
  { status: 'unavailable', error: { kind: 'network' } },
])('a $status team session never mounts protected content or shows the dashboard', (snapshot) => {
  navigation.pathname = '/console/teams';
  vi.mocked(useAuth).mockReturnValue(createAuthView(snapshot));
  render(
    <ConsoleTestProvider>
      <ConsoleAuthBoundary ownerId="42">
        <button type="button">Private action</button>
      </ConsoleAuthBoundary>
    </ConsoleTestProvider>,
  );
  expect(screen.queryByText('Private action')).not.toBeInTheDocument();
  expect(navigation.replace).not.toHaveBeenCalled();
  if (snapshot.status === 'restoring') {
    expect(screen.getByRole('heading', { level: 1, name: 'Team management' })).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent(/session/i);
  }
});

test.each<AuthSnapshot>([
  { status: 'restoring' },
  { status: 'unavailable', error: { kind: 'network' } },
])(
  'a $status transition removes private dialog portals and releases focus for session retry',
  async (snapshot) => {
    const user = userEvent.setup();
    const auth = createAuthView();
    const initialOverflow = document.body.style.overflow;
    vi.mocked(useAuth).mockReturnValue(auth);
    const content = (
      <ConsoleTestProvider>
        <ConsoleAuthBoundary ownerId="42">
          <Dialog title="Private API key" closeLabel="Close key" open onOpenChange={vi.fn()}>
            <p>oa_demo_private_portal_secret</p>
          </Dialog>
        </ConsoleAuthBoundary>
      </ConsoleTestProvider>
    );
    const view = render(content);
    expect(await screen.findByRole('dialog')).toBeVisible();
    expect(document.body).toHaveTextContent('oa_demo_private_portal_secret');
    vi.mocked(useAuth).mockReturnValue({ ...createAuthView(snapshot), restore: auth.restore });
    view.rerender(
      <ConsoleTestProvider>
        <ConsoleAuthBoundary ownerId="42">
          <Dialog title="Private API key" closeLabel="Close key" open onOpenChange={vi.fn()}>
            <p>oa_demo_private_portal_secret</p>
          </Dialog>
        </ConsoleAuthBoundary>
      </ConsoleTestProvider>,
    );
    expect(screen.queryByRole('dialog', { hidden: true })).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('oa_demo_private_portal_secret');
    expect(document.body.style.overflow).toBe(initialOverflow);
    if (snapshot.status === 'restoring') {
      vi.mocked(useAuth).mockReturnValue({
        ...auth,
        isLogin: false,
        status: 'unavailable',
        user: null,
        error: { kind: 'network' },
      });
      view.rerender(
        <ConsoleTestProvider>
          <ConsoleAuthBoundary ownerId="42">
            <Dialog title="Private API key" closeLabel="Close key" open onOpenChange={vi.fn()}>
              <p>oa_demo_private_portal_secret</p>
            </Dialog>
          </ConsoleAuthBoundary>
        </ConsoleTestProvider>,
      );
    }
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(auth.restore).toHaveBeenCalledExactlyOnceWith(false);
    expect(navigation.refresh).toHaveBeenCalledOnce();
  },
);

test('an anonymous transition immediately unmounts the previous personal subtree', () => {
  const auth = createAuthView();
  vi.mocked(useAuth).mockReturnValue(auth);
  const view = render(
    <ConsoleTestProvider>
      <ConsoleAuthBoundary ownerId="42">
        <input aria-label="Private draft" defaultValue="secret draft" />
      </ConsoleAuthBoundary>
    </ConsoleTestProvider>,
  );
  vi.mocked(useAuth).mockReturnValue({
    ...auth,
    isLogin: false,
    revision: 1,
    status: 'anonymous',
    user: null,
    error: null,
  });
  view.rerender(
    <ConsoleTestProvider>
      <ConsoleAuthBoundary ownerId="42">
        <input aria-label="Private draft" defaultValue="secret draft" />
      </ConsoleAuthBoundary>
    </ConsoleTestProvider>,
  );
  expect(screen.queryByLabelText('Private draft')).not.toBeInTheDocument();
  expect(navigation.replace).toHaveBeenCalledWith('/login?next=%2Fconsole%2Fusage');
});

test('successful explicit session retry refreshes server content only after authentication is confirmed', async () => {
  const auth = createAuthView({ status: 'unavailable', error: { kind: 'network' } });
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof auth.restore>>>();
  vi.mocked(auth.restore).mockReturnValue(pending.promise);
  vi.mocked(useAuth).mockReturnValue(auth);
  render(
    <ConsoleTestProvider>
      <ConsoleAuthBoundary ownerId="42" />
    </ConsoleTestProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(auth.restore).toHaveBeenCalledExactlyOnceWith(false);
  expect(navigation.refresh).not.toHaveBeenCalled();
  await act(async () => {
    pending.resolve({ ok: true, data: session });
    await pending.promise;
  });
  expect(navigation.refresh).toHaveBeenCalledOnce();
});

test.each([
  { ok: true, data: null },
  { ok: false, error: { kind: 'network' } },
] as const)('session retry does not refresh when it returns %j', async (result) => {
  const auth = createAuthView({ status: 'unavailable', error: { kind: 'network' } });
  vi.mocked(auth.restore).mockResolvedValue(result);
  vi.mocked(useAuth).mockReturnValue(auth);
  render(
    <ConsoleTestProvider>
      <ConsoleAuthBoundary ownerId="42" />
    </ConsoleTestProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await act(async () => {
    await Promise.resolve();
  });
  expect(navigation.refresh).not.toHaveBeenCalled();
});

test('a server-rendered restoring boundary rechecks its session and refreshes after recovery', async () => {
  const auth = createAuthView({ status: 'restoring' });
  vi.mocked(useAuth).mockReturnValue(auth);
  render(
    <ConsoleTestProvider>
      <ConsoleAuthBoundary />
    </ConsoleTestProvider>,
  );
  await waitFor(() => expect(auth.restore).toHaveBeenCalledExactlyOnceWith(false));
  await waitFor(() => expect(navigation.refresh).toHaveBeenCalledOnce());
});

test('a client-authenticated boundary refreshes server content when the server has not authorized it', async () => {
  render(
    <ConsoleTestProvider>
      <ConsoleAuthBoundary />
    </ConsoleTestProvider>,
  );
  await waitFor(() => expect(navigation.refresh).toHaveBeenCalled());
  expect(navigation.replace).not.toHaveBeenCalled();
});

test('B-C1 switching identities hides stale server-owned resources and refreshes only once', () => {
  const auth = createAuthView();
  vi.mocked(useAuth).mockReturnValue({
    ...auth,
    user: { id: '99', username: 'bob', displayName: 'Bob' },
  });
  const content = (
    <ConsoleTestProvider>
      <ConsoleAuthBoundary ownerId="42">
        <p>Alice billing resources</p>
      </ConsoleAuthBoundary>
    </ConsoleTestProvider>
  );
  const view = render(content);
  expect(screen.queryByText('Alice billing resources')).not.toBeInTheDocument();
  expect(navigation.refresh).toHaveBeenCalledOnce();
  view.rerender(
    <ConsoleTestProvider>
      <ConsoleAuthBoundary ownerId="42">
        <p>Alice billing resources</p>
      </ConsoleAuthBoundary>
    </ConsoleTestProvider>,
  );
  expect(navigation.refresh).toHaveBeenCalledOnce();
});

test('B-C1 switching to another user removes an open private portal until matching resources arrive', async () => {
  const auth = createAuthView();
  vi.mocked(useAuth).mockReturnValue(auth);
  const view = render(
    <ConsoleTestProvider>
      <ConsoleAuthBoundary ownerId="42">
        <Dialog title="Private key" closeLabel="Close" open onOpenChange={vi.fn()}>
          <p>Alice secret</p>
        </Dialog>
      </ConsoleAuthBoundary>
    </ConsoleTestProvider>,
  );
  expect(await screen.findByRole('dialog')).toBeVisible();
  vi.mocked(useAuth).mockReturnValue({
    ...auth,
    user: { id: '99', username: 'bob', displayName: 'Bob' },
  });
  view.rerender(
    <ConsoleTestProvider>
      <ConsoleAuthBoundary ownerId="42">
        <Dialog title="Private key" closeLabel="Close" open onOpenChange={vi.fn()}>
          <p>Alice secret</p>
        </Dialog>
      </ConsoleAuthBoundary>
    </ConsoleTestProvider>,
  );
  expect(screen.queryByRole('dialog', { hidden: true })).not.toBeInTheDocument();
  expect(document.body).not.toHaveTextContent('Alice secret');
  expect(navigation.refresh).toHaveBeenCalledOnce();
  view.rerender(
    <ConsoleTestProvider>
      <ConsoleAuthBoundary ownerId="99">
        <p>Bob resources</p>
      </ConsoleAuthBoundary>
    </ConsoleTestProvider>,
  );
  expect(screen.getByText('Bob resources')).toBeVisible();
});

test.each([
  { result: { ok: true, data: null }, outcome: 'anonymous' },
  { result: { ok: false, error: { kind: 'network' } }, outcome: 'unavailable' },
] as const)(
  'a rejected server snapshot reconciles an authenticated client to $outcome instead of spinning forever',
  async ({ result, outcome }) => {
    installAuthBrowserPorts();
    const original = await vi.importActual<typeof AuthModule>('../../../../modules/auth');
    vi.mocked(useAuth).mockImplementation(original.useAuth);
    const restore = vi.fn().mockResolvedValue(result);
    render(
      <ConsoleTestProvider>
        <original.AuthProvider
          initialSnapshot={{
            status: 'authenticated',
            session: {
              ...session,
              accessExpiresAt: Date.now() + 3600000,
              sessionExpiresAt: Date.now() + 3600000,
            },
          }}
          actions={{ restore, login: vi.fn(), logout: vi.fn() }}
        >
          <ConsoleAuthBoundary />
        </original.AuthProvider>
      </ConsoleTestProvider>,
    );
    await waitFor(() => expect(restore).toHaveBeenCalledTimes(1));
    if (outcome === 'anonymous')
      await waitFor(() =>
        expect(navigation.replace).toHaveBeenCalledWith('/login?next=%2Fconsole%2Fusage'),
      );
    else {
      expect(await screen.findByRole('alert')).toHaveTextContent('Unable to connect.');
      expect(navigation.replace).not.toHaveBeenCalled();
      expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled();
    }
    expect(navigation.refresh).not.toHaveBeenCalled();
  },
);

test('a missing server owner restores a valid client once and refreshes once', async () => {
  installAuthBrowserPorts();
  const original = await vi.importActual<typeof AuthModule>('../../../../modules/auth');
  vi.mocked(useAuth).mockImplementation(original.useAuth);
  const current = {
    ...session,
    accessExpiresAt: Date.now() + 3600000,
    sessionExpiresAt: Date.now() + 3600000,
  };
  const restore = vi.fn().mockResolvedValue({ ok: true, data: current });
  render(
    <ConsoleTestProvider>
      <original.AuthProvider
        initialSnapshot={{ status: 'authenticated', session: current }}
        actions={{ restore, login: vi.fn(), logout: vi.fn() }}
      >
        <ConsoleAuthBoundary />
      </original.AuthProvider>
    </ConsoleTestProvider>,
  );
  await waitFor(() => expect(navigation.refresh).toHaveBeenCalledTimes(1));
  expect(restore).toHaveBeenCalledTimes(1);
  expect(navigation.replace).not.toHaveBeenCalled();
});

function installAuthBrowserPorts() {
  vi.stubGlobal(
    'BroadcastChannel',
    vi.fn(function createChannel() {
      return { close: vi.fn(), addEventListener: vi.fn(), postMessage: vi.fn() };
    }),
  );
  vi.stubGlobal('navigator', {
    locks: { request: (_name: string, _options: unknown, task: () => Promise<unknown>) => task() },
  });
}
