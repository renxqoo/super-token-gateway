import { AccountQueryProvider } from '../../../../lib/query';
import { fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { expect, test, vi } from 'vitest';
import { Toaster } from '../../../../components/ui/toast';
import { testMessages } from '../../../../i18n/testing/messages';
import Keys from '../keys/page';

const list = vi.hoisted(() => vi.fn());
vi.mock('../../../../modules/auth', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useAuth: () => ({
    status: 'authenticated',
    isLogin: true,
    user: { id: '42' },
    error: null,
    revision: 0,
    restore: vi.fn(),
  }),
}));
vi.mock('../../../../lib/navigation', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useRouter: () => ({ refresh: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/console/keys',
}));
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams() }));
vi.mock('../../../../modules/auth/server', () => ({
  readNextAuthSnapshot: () =>
    Promise.resolve({ status: 'authenticated', session: { user: { id: '42' } } }),
}));
vi.mock('../../../_actions/console', () => ({
  createKey: vi.fn(),
  updateKey: vi.fn(),
  revokeKey: vi.fn(),
  setKeyEnabled: vi.fn(),
}));

vi.mock('../../../../modules/console/keys/server', () => ({
  readPublicApiOrigin: () => null,
  readKeys: async (owner: { id: string }) => ({
    owner,
    result: await list(),
    dataUpdatedAt: Date.now(),
  }),
}));

function keyResult(name: string) {
  return {
    ok: true,
    data: {
      items: [
        {
          id: '3',
          name,
          maskedKey: 'sk-abCD**********wXYZ',
          enabled: true,
          createdAt: '2026-10-23T00:00:00Z',
          expiresAt: '2027-01-01T00:00:00Z',
          revokedAt: null,
          budgetMicro: '10000',
          spentMicro: '0',
          reservedMicro: '0',
          models: ['local/model'],
          status: 'active',
        },
      ],
      total: '1',
      page: 1,
      size: 20,
    },
  };
}

function wrap(child: React.ReactNode) {
  return (
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={testMessages.en}>
      <AccountQueryProvider
        source={{
          getIdentity: () => ({ status: 'authenticated', owner: { id: '42' }, revision: 0 }),
          subscribe: () => () => {},
        }}
      >
        <Toaster>{child}</Toaster>
      </AccountQueryProvider>
    </NextIntlClientProvider>
  );
}

test('the create link opens the dialog even while the browser still has the previous URL', async () => {
  list.mockResolvedValue(keyResult('Project'));
  const view = render(wrap(await Keys({ searchParams: Promise.resolve({ create: '1' }) })));
  expect(await screen.findByRole('dialog', { name: 'Create an API key' })).toBeVisible();
  view.rerender(wrap(await Keys()));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

test('server refresh for the same account replaces stale keys and closes the previous dialog', async () => {
  list.mockResolvedValue(keyResult('Before server refresh'));
  const view = render(wrap(await Keys()));
  expect(screen.getByText('Before server refresh')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Create API key' }));
  expect(await screen.findByRole('dialog', { name: 'Create an API key' })).toBeVisible();
  list.mockResolvedValue(keyResult('After server refresh'));
  view.rerender(wrap(await Keys()));
  expect(screen.getByText('After server refresh')).toBeVisible();
  expect(screen.queryByText('Before server refresh')).not.toBeInTheDocument();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});
