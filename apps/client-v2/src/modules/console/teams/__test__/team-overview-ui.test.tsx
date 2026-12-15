import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import { AccountQueryProvider, type AccountQueryIdentity } from '../../../../lib/query';
import { AuthProvider } from '../../../auth';
import { ConsoleAccountProvider } from '../../account';
import { TeamOverviewPage } from '../team-overview-page';
import { TeamBillingPage } from '../team-workspace-pages';
import { ConsoleWorkspaceBreadcrumb } from '../workspace-navigation';
import { WorkspaceSwitcher } from '../workspace-switcher';

const navState = vi.hoisted(() => ({ pathname: '/console' }));
vi.mock('../../../../lib/navigation', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  usePathname: () => navState.pathname,
}));

afterEach(() => {
  vi.unstubAllGlobals();
  navState.pathname = '/console';
});

const teamA = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
const teamB = 'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb';
const memberId = 'cccccccc-cccc-4ccc-cccc-cccccccccccc';
const owner = { id: '42', issuer: 'https://gateway.example.com' };
const identity: AccountQueryIdentity = { status: 'authenticated', owner, revision: 0 };
const source = { getIdentity: () => identity, subscribe: () => () => {} };

const fullCaps = {
  enabled: true,
  workspace_read: true,
  funding: true,
  funding_history_read: true,
  member_account_read: true,
  invitations: true,
  key_management: true,
  enterprise_keys: true,
  enterprise_streaming: false,
  usage: true,
};

function renderWithProviders(ui: React.ReactNode) {
  const session = {
    user: { ...owner, username: 'alice', displayName: 'Alice' },
    accessExpiresAt: Date.now() + 60000,
    sessionExpiresAt: Date.now() + 120000,
  };
  return render(
    <ConsoleTestProvider initialLocale="en">
      <AuthProvider
        initialSnapshot={{ status: 'authenticated', session }}
        actions={{
          restore: () => Promise.resolve({ ok: true, data: session }),
          login: () => Promise.resolve({ ok: true, data: session }),
          logout: () => Promise.resolve({ ok: true, data: null }),
        }}
      >
        <ConsoleAccountProvider account={session.user}>
          <AccountQueryProvider source={source}>{ui}</AccountQueryProvider>
        </ConsoleAccountProvider>
      </AuthProvider>
    </ConsoleTestProvider>,
  );
}

function usagePayload(status: 'active' | 'suspended', start: string, end: string) {
  return {
    team_id: teamA,
    team_status: status,
    team_version: '1',
    start_timestamp: start,
    end_timestamp: end,
    quota_per_usd: '1000000',
    source: {
      name: 'enterprise_settlement_receipts',
      ledger: true,
      refunds_included: false,
      completeness: 'successful_dispatch_results_only',
    },
    summary: {
      record_count: '4',
      charged_quota: '100000',
      input_tokens: '1200',
      output_tokens: '800',
    },
    has_records: true,
    time_series: true,
    by_model: [
      {
        model: 'gpt-4o',
        record_count: '3',
        charged_quota: '75000',
        input_tokens: '900',
        output_tokens: '600',
      },
      {
        model: 'claude-sonnet-4',
        record_count: '1',
        charged_quota: '25000',
        input_tokens: '300',
        output_tokens: '200',
      },
    ],
    by_member: [
      {
        member_id: memberId,
        record_count: '4',
        charged_quota: '100000',
        input_tokens: '1200',
        output_tokens: '800',
      },
    ],
  };
}

function trendPayload(start: string, end: string) {
  const mid = String(Math.floor((Number(start) + Number(end)) / 2));
  return {
    team_id: teamA,
    start_timestamp: start,
    end_timestamp: end,
    granularity: 'day',
    summary: usagePayload('active', start, end).summary,
    series: [
      {
        start_timestamp: start,
        end_timestamp: mid,
        record_count: '1',
        charged_quota: '25000',
        input_tokens: '300',
        output_tokens: '200',
      },
      {
        start_timestamp: mid,
        end_timestamp: end,
        record_count: '3',
        charged_quota: '75000',
        input_tokens: '900',
        output_tokens: '600',
      },
    ],
  };
}

function mockTeamOverviewApi({
  role = 'team_leader',
  status = 'active',
}: {
  role?: 'team_leader' | 'team_member';
  status?: 'active' | 'suspended';
} = {}) {
  const workspace = { workspace_type: 'team', team_id: teamA, name: 'North Studio', role, status };
  const second = {
    workspace_type: 'team',
    team_id: teamB,
    name: 'South Lab',
    role: 'team_member',
    status: 'active',
  };
  const routes: Record<string, () => unknown> = {
    capabilities: () => fullCaps,
    workspaces: () => ({
      personal: { workspace_type: 'personal', team_id: null, role: 'owner' },
      teams_available: true,
      teams: { page: 1, page_size: 20, has_more: false, items: [workspace, second] },
    }),
    received: () => ({ page: 1, page_size: 20, has_more: false, items: [] }),
    workspace: () => workspace,
    account: () => ({
      team_id: teamA,
      team_status: status,
      team_version: '1',
      member_id: memberId,
      role,
      status: 'active',
      version: '1',
      account_provisioned: true,
      available_quota: '250000',
      used_quota: '50000',
      quota_per_usd: '1000000',
    }),
    funds: () => ({
      team_id: teamA,
      quota_per_usd: '1000000',
      pool_available_quota: '500000',
      members_available_quota: '250000',
      total_available_quota: '750000',
      members_used_quota: '125000',
    }),
    history: () => ({ team_id: teamA, page: 1, page_size: 20, has_more: false, items: [] }),
  };
  vi.spyOn(globalThis, 'fetch').mockImplementation((request) => {
    const url = new URL(
      request instanceof Request ? request.url : request,
      'https://client.example.com',
    );
    const key = url.pathname.split('/').at(-1) ?? '';
    const start = url.searchParams.get('start') ?? '1794395200';
    const end = url.searchParams.get('end') ?? '1795000000';
    if (key === 'usage')
      return Promise.resolve(Response.json({ ok: true, data: usagePayload(status, start, end) }));
    if (key === 'usageTrend')
      return Promise.resolve(Response.json({ ok: true, data: trendPayload(start, end) }));
    if (Object.hasOwn(routes, key))
      return Promise.resolve(Response.json({ ok: true, data: routes[key]() }));
    throw new Error(`Unexpected ${url.pathname}`);
  });
}

test('header breadcrumb renders workspace badge, separator, and active section for personal, active team, and suspended team', async () => {
  vi.stubGlobal('BroadcastChannel', void 0);
  navState.pathname = '/console/usage';
  mockTeamOverviewApi({ role: 'team_leader', status: 'active' });
  const personal = renderWithProviders(<ConsoleWorkspaceBreadcrumb />);

  expect(screen.getByRole('link', { name: 'Personal space' })).toHaveAttribute(
    'href',
    '/console?workspace=personal',
  );
  expect(screen.getByText('Usage')).toHaveClass('font-semibold');
  personal.unmount();

  navState.pathname = `/console/teams/${teamA}/keys`;
  const activeTeam = renderWithProviders(<ConsoleWorkspaceBreadcrumb />);
  const activeBadge = await screen.findByText('Team leader');
  expect(activeBadge).toHaveClass('bg-primary');
  expect(screen.getByRole('link', { name: 'North Studio' })).toHaveAttribute(
    'href',
    `/console/teams/${teamA}`,
  );
  expect(screen.getByText('API keys')).toHaveClass('font-semibold');
  activeTeam.unmount();

  navState.pathname = `/console/teams/${teamA}/usage`;
  mockTeamOverviewApi({ role: 'team_leader', status: 'suspended' });
  renderWithProviders(<ConsoleWorkspaceBreadcrumb />);
  const suspendedBadge = await screen.findByText('Team leader · Frozen');
  expect(suspendedBadge).toHaveClass('bg-amber-100');
  expect(screen.getByText('Usage & reconciliation')).toHaveClass('font-semibold');
});

test('workspace switcher shows suspended amber avatar in trigger and team list', async () => {
  vi.stubGlobal('BroadcastChannel', void 0);
  navState.pathname = `/console/teams/${teamA}`;
  mockTeamOverviewApi({ role: 'team_leader', status: 'suspended' });
  const user = userEvent.setup();
  renderWithProviders(<WorkspaceSwitcher />);

  const trigger = await screen.findByRole('button', { name: 'Switch workspace' });
  expect(await within(trigger).findByText('Frozen')).toHaveClass('bg-amber-100');
  const triggerAvatar = trigger.querySelector('[aria-hidden="true"]');
  expect(triggerAvatar).toHaveClass('bg-amber-100');

  await user.click(trigger);
  const menu = await screen.findByRole('menu');
  const northItem = within(menu).getByRole('menuitem', { name: /North Studio/ });
  const southItem = within(menu).getByRole('menuitem', { name: /South Lab/ });
  expect(northItem.querySelector('[aria-hidden="true"]')).toHaveClass('bg-amber-100');
  expect(southItem.querySelector('[aria-hidden="true"]')).toHaveClass('bg-primary');
});

test('team overview renders dark hero funds banner with quota bar and consumption charts, while billing renders KPI cards', async () => {
  vi.stubGlobal('BroadcastChannel', void 0);
  mockTeamOverviewApi({ role: 'team_leader', status: 'active' });

  const { unmount } = renderWithProviders(
    <TeamOverviewPage
      teamId={teamA}
      now={1795000000}
      actions={{ read: vi.fn(), submit: vi.fn() }}
    />,
  );

  expect(await screen.findByText('75.0000')).toBeVisible();
  expect(screen.getByText(/≈ \$0\.7500 USD/)).toBeVisible();
  expect(screen.getByText('57.1%')).toBeVisible();
  expect(screen.getByText('28.6%')).toBeVisible();
  expect(screen.getByText('14.3%')).toBeVisible();
  expect(screen.getByRole('link', { name: 'Members & invitations' })).toHaveAttribute(
    'href',
    `/console/teams/${teamA}/members`,
  );
  expect(screen.getByRole('link', { name: 'Credits & ledger' })).toHaveAttribute(
    'href',
    `/console/teams/${teamA}/billing`,
  );
  expect(await screen.findByRole('heading', { name: 'Usage by model' })).toBeVisible();
  expect(screen.getByRole('heading', { name: 'Usage by member' })).toBeVisible();
  expect(await screen.findByText('(75.0%)')).toBeVisible();
  expect(screen.getByText('(25.0%)')).toBeVisible();
  const modelHref = new URL(
    screen.getByRole('link', { name: /gpt-4o/ }).getAttribute('href') ?? '',
    'https://client.example.com',
  );
  expect(modelHref.pathname).toBe(`/console/teams/${teamA}/usage`);
  expect(modelHref.searchParams.get('model')).toBe('gpt-4o');
  expect(modelHref.hash).toBe('#by-model');
  unmount();

  renderWithProviders(<TeamBillingPage teamId={teamA} />);
  expect(await screen.findByText('≈ $0.7500 USD')).toBeVisible();
  expect(screen.getByText('≈ $0.5000 USD')).toBeVisible();
  expect(screen.getByText('≈ $0.2500 USD')).toBeVisible();
  expect(screen.getByText('≈ $0.1250 USD')).toBeVisible();
});

test('member overview renders dark hero balance banner with quota bar and member actions', async () => {
  vi.stubGlobal('BroadcastChannel', void 0);
  mockTeamOverviewApi({ role: 'team_member', status: 'active' });
  renderWithProviders(
    <TeamOverviewPage
      teamId={teamA}
      now={1795000000}
      actions={{ read: vi.fn(), submit: vi.fn() }}
    />,
  );

  expect(await screen.findByText('Available credits · North Studio')).toBeVisible();
  expect(screen.getByText('25.0000')).toBeVisible();
  expect(screen.getByText('≈ $0.2500 USD')).toBeVisible();
  expect(screen.getByText('16.7%')).toBeVisible();
  expect(screen.getByText('83.3%')).toBeVisible();
  expect(screen.getByRole('link', { name: 'Credits & ledger' })).toHaveAttribute(
    'href',
    `/console/teams/${teamA}/billing`,
  );
  expect(screen.getByRole('link', { name: 'API keys' })).toHaveAttribute(
    'href',
    `/console/teams/${teamA}/keys`,
  );
});
