import { expect, test, vi } from 'vitest';
import type { AuthSnapshot } from '../../../../modules/auth';
import Dashboard from '../page';
import Ledger from '../billing/ledger/page';
import {
  readWallet,
  readTopupOrders,
  readLedger,
  readPaymentCapabilities,
  readStripeCapabilities,
} from '../../../../modules/console/billing/server';
import { ConsoleAuthBoundary } from '../console-auth-boundary';
import { readKeys } from '../../../../modules/console/keys/server';
import { readAnalytics } from '../../../../modules/console/analytics/server';
import { runConsoleQuery } from '../../../../modules/console/service/server';
import type * as AnalyticsServer from '../../../../modules/console/analytics/server';
import Keys from '../keys/page';
import Usage from '../usage/page';
import Billing from '../billing/page';

const read = vi.hoisted(() => vi.fn());
vi.mock('../../../../modules/auth/server', () => ({ readNextAuthSnapshot: read }));
vi.mock('../../../../modules/console/service/server', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  runConsoleQuery: vi.fn(() => Promise.resolve({ ok: false, error: { kind: 'network' } })),
}));
vi.mock('../../../_actions/payments', () => ({
  createStripeCheckout: vi.fn(),
  createPaymentOrder: vi.fn(),
  requestInvoiceAction: vi.fn(),
}));
vi.mock('../../../../modules/console/billing/server', () => ({
  readTopupOrders: vi.fn((owner) =>
    Promise.resolve({
      owner,
      result: { ok: false, error: { kind: 'network' } },
      dataUpdatedAt: Date.now(),
    }),
  ),
  readLedger: vi.fn((owner) =>
    Promise.resolve({
      owner,
      result: { ok: false, error: { kind: 'forbidden' } },
      dataUpdatedAt: Date.now(),
    }),
  ),
  readInvoices: vi.fn(() => Promise.resolve({ ok: true, data: [] })),
  readStripeCapabilities: vi.fn((owner) =>
    Promise.resolve({
      owner,
      result: { ok: false, error: { kind: 'network' } },
      dataUpdatedAt: Date.now(),
    }),
  ),
  readPaymentCapabilities: vi.fn((owner) =>
    Promise.resolve({
      owner,
      result: { ok: false, error: { kind: 'network' } },
      dataUpdatedAt: Date.now(),
    }),
  ),
  readWallet: vi.fn((owner) =>
    Promise.resolve({
      owner,
      result: { ok: false, error: { kind: 'network' } },
      dataUpdatedAt: Date.now(),
    }),
  ),
}));
vi.mock('../../../_actions/console', () => ({
  createKey: vi.fn(),
  updateKey: vi.fn(),
  revokeKey: vi.fn(),
  setKeyEnabled: vi.fn(),
}));

vi.mock('../../../../modules/console/keys/server', () => ({
  readPublicApiOrigin: () => null,
  readKeys: vi.fn((owner) =>
    Promise.resolve({
      owner,
      result: { ok: false, error: { kind: 'network' } },
      dataUpdatedAt: Date.now(),
    }),
  ),
}));
vi.mock('../../../../modules/console/analytics/server', async (importOriginal) => ({
  ...(await importOriginal<typeof AnalyticsServer>()),
  defaultAnalyticsQuery: () => ({
    from: '2026-11-01T00:00:00Z',
    to: '2026-11-02T00:00:00Z',
    page: 1,
    size: 20,
  }),
  readAnalytics: vi.fn((owner, query) =>
    Promise.resolve({
      owner,
      query,
      result: { ok: false, error: { kind: 'network' } },
      dataUpdatedAt: Date.now(),
    }),
  ),
}));

function dashboard(workspace?: string) {
  return Dashboard({
    params: Promise.resolve({ locale: 'en' }),
    searchParams: Promise.resolve({ workspace }),
  });
}

const pages = [dashboard, Keys, Usage, Ledger, Billing];
const snapshots: AuthSnapshot[] = [
  { status: 'anonymous' },
  { status: 'restoring' },
  { status: 'unavailable', error: { kind: 'network' } },
];
const privateReads = [
  readKeys,
  readAnalytics,
  readLedger,
  readWallet,
  readPaymentCapabilities,
  readStripeCapabilities,
  readTopupOrders,
];

test.each(pages)(
  'protected page %s requests recovery without fetching private data before authentication',
  async (page) => {
    for (const snapshot of snapshots) {
      read.mockResolvedValue(snapshot);
      vi.mocked(runConsoleQuery).mockClear();
      for (const action of privateReads) vi.mocked(action).mockClear();
      expect(await page()).toMatchObject({ type: ConsoleAuthBoundary });
      expect(runConsoleQuery).not.toHaveBeenCalled();
      for (const action of privateReads) expect(action).not.toHaveBeenCalled();
    }
  },
);

test.each([
  { name: 'dashboard', page: dashboard, reads: [readAnalytics, readWallet] },
  { name: 'keys', page: Keys, reads: [readKeys] },
  { name: 'usage', page: Usage, reads: [readAnalytics] },
  { name: 'ledger', page: Ledger, reads: [readLedger] },
  {
    name: 'billing',
    page: Billing,
    reads: [
      readWallet,
      readPaymentCapabilities,
      readStripeCapabilities,
      readTopupOrders,
      readLedger,
    ],
  },
  {
    name: 'billing orders tab',
    page: () => Billing({ searchParams: Promise.resolve({ tab: 'orders' }) }),
    reads: [
      readWallet,
      readPaymentCapabilities,
      readStripeCapabilities,
      readTopupOrders,
      readLedger,
    ],
  },
])(
  'authenticated $name page binds its private reads and rendered boundary to the verified owner',
  async ({ page, reads }) => {
    const owner = { id: '9007199254740993', issuer: '075dedd0-b99c-47a2-80fd-e4d8cda7211e' };
    read.mockResolvedValue({ status: 'authenticated', session: { user: owner } });
    for (const action of privateReads) vi.mocked(action).mockClear();
    expect(await page()).toMatchObject({
      type: ConsoleAuthBoundary,
      props: { ownerId: owner.id, ownerIssuer: owner.issuer },
    });
    for (const action of reads) {
      expect(action).toHaveBeenCalledOnce();
      expect(vi.mocked(action).mock.calls[0]?.[0]).toEqual(owner);
    }
    for (const action of privateReads.filter(
      (candidate) => !reads.some((expected) => expected === candidate),
    ))
      expect(action).not.toHaveBeenCalled();
  },
);

test('an explicit personal overview skips team discovery', async () => {
  const owner = { id: '42', issuer: 'https://gateway.example.com' };
  read.mockResolvedValue({ status: 'authenticated', session: { user: owner } });
  vi.mocked(runConsoleQuery).mockClear();

  expect(await dashboard('personal')).toMatchObject({ type: ConsoleAuthBoundary });
  expect(runConsoleQuery).not.toHaveBeenCalled();
});
