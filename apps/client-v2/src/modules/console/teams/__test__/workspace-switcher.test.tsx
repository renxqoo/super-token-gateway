import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import { AccountQueryProvider, type AccountQueryIdentity } from '../../../../lib/query';
import { AuthProvider } from '../../../auth';
import { ConsoleAccountProvider } from '../../account';
import { TeamOverviewPage } from '../team-overview-page';
import {
  TeamBillingPage,
  TeamKeysPage,
  TeamMembersPage,
  TeamUsagePage,
} from '../team-workspace-pages';
import { TeamWorkspace } from '../team-workspace';
import { ConsoleWorkspaceNav } from '../workspace-navigation';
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

function mockTeamApi({
  role = 'team_leader',
  status = 'active',
  pendingCount = 2,
}: {
  role?: 'team_leader' | 'team_member';
  status?: 'active' | 'suspended';
  pendingCount?: number;
} = {}) {
  const workspace = {
    workspace_type: 'team',
    team_id: teamA,
    name: 'North Studio',
    role,
    status,
  };
  const second = {
    workspace_type: 'team',
    team_id: teamB,
    name: 'South Lab',
    role: 'team_member',
    status: 'active',
  };
  vi.spyOn(globalThis, 'fetch').mockImplementation((request) => {
    const url = new URL(
      request instanceof Request ? request.url : request,
      'https://client.example.com',
    );
    const p = url.pathname;
    if (p.endsWith('/capabilities'))
      return Promise.resolve(Response.json({ ok: true, data: fullCaps }));
    if (p.endsWith('/workspaces'))
      return Promise.resolve(
        Response.json({
          ok: true,
          data: {
            personal: { workspace_type: 'personal', team_id: null, role: 'owner' },
            teams_available: true,
            teams: { page: 1, page_size: 20, has_more: false, items: [workspace, second] },
          },
        }),
      );
    if (p.endsWith('/received'))
      return Promise.resolve(
        Response.json({
          ok: true,
          data: {
            page: 1,
            page_size: 20,
            has_more: false,
            items: Array.from({ length: pendingCount }, (_, index) => ({
              invitation_id: `11111111-1111-4111-8111-11111111111${index}`,
              team_id: teamB,
              target_user_id: owner.id,
              status: 'pending',
              version: '1',
              created_at: '2026-11-20T00:00:00Z',
              expires_at: '2030-01-01T00:00:00Z',
            })),
          },
        }),
      );
    if (p.endsWith('/workspace'))
      return Promise.resolve(Response.json({ ok: true, data: workspace }));
    if (p.endsWith('/account'))
      return Promise.resolve(
        Response.json({
          ok: true,
          data: {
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
          },
        }),
      );
    if (p.endsWith('/funds'))
      return Promise.resolve(
        Response.json({
          ok: true,
          data: {
            team_id: teamA,
            quota_per_usd: '1000000',
            pool_available_quota: '500000',
            members_available_quota: '250000',
            total_available_quota: '750000',
            members_used_quota: '125000',
          },
        }),
      );
    if (p.endsWith('/usage'))
      return Promise.resolve(
        Response.json({
          ok: true,
          data: {
            team_id: teamA,
            team_status: status,
            team_version: '1',
            start_timestamp: '1794395200',
            end_timestamp: '1795000000',
            quota_per_usd: '1000000',
            source: {
              name: 'enterprise_settlement_receipts',
              ledger: true,
              refunds_included: false,
              completeness: 'successful_dispatch_results_only',
            },
            summary: {
              record_count: '0',
              charged_quota: '0',
              input_tokens: '0',
              output_tokens: '0',
            },
            has_records: false,
            time_series: false,
            by_model: [],
            by_member: [],
          },
        }),
      );
    if (p.endsWith('/keys'))
      return Promise.resolve(
        Response.json({
          ok: true,
          data: { team_id: teamA, page: 1, page_size: 20, has_more: false, items: [] },
        }),
      );
    if (p.endsWith('/members') || p.endsWith('/invitations') || p.endsWith('/history'))
      return Promise.resolve(
        Response.json({
          ok: true,
          data: { team_id: teamA, page: 1, page_size: 20, has_more: false, items: [] },
        }),
      );
    throw new Error(`Unexpected ${p}`);
  });
}

test('workspace switcher lists personal space, joined teams, and pending invitation badge', async () => {
  vi.stubGlobal('BroadcastChannel', void 0);
  mockTeamApi({ pendingCount: 2 });
  const user = userEvent.setup();
  renderWithProviders(<WorkspaceSwitcher />);

  const trigger = screen.getByRole('button', { name: 'Switch workspace' });
  await user.click(trigger);

  const menu = await screen.findByRole('menu');
  expect(within(menu).getByRole('menuitem', { name: /Personal space/ })).toHaveAttribute(
    'href',
    '/console?workspace=personal',
  );
  expect(within(menu).getByRole('menuitem', { name: /North Studio/ })).toHaveAttribute(
    'href',
    `/console/teams/${teamA}`,
  );
  const invitations = within(menu).getByRole('menuitem', { name: /Received invitations/ });
  expect(invitations).toHaveAttribute('href', '/console/teams');
  expect(within(invitations).getByText('2')).toBeVisible();
});

test.each([
  {
    role: 'team_leader' as const,
    status: 'active' as const,
    expected: [
      'Overview',
      'Usage & reconciliation',
      'API keys',
      'Credits & ledger',
      'Members & invitations',
      'Support',
      'Model library',
      'Documentation',
    ],
  },
  {
    role: 'team_member' as const,
    status: 'active' as const,
    expected: [
      'Overview',
      'API keys',
      'Credits & ledger',
      'Support',
      'Model library',
      'Documentation',
    ],
  },
  {
    role: 'team_leader' as const,
    status: 'suspended' as const,
    expected: [
      'Overview',
      'Usage & reconciliation',
      'API keys',
      'Credits & ledger',
      'Support',
      'Model library',
      'Documentation',
    ],
  },
])(
  'team sidebar renders context-aware navigation for $role when team is $status',
  async ({ role, status, expected }) => {
    vi.stubGlobal('BroadcastChannel', void 0);
    navState.pathname = `/console/teams/${teamA}/usage`;
    mockTeamApi({ role, status });
    renderWithProviders(<ConsoleWorkspaceNav />);

    if (role === 'team_leader') await screen.findByRole('link', { name: 'Usage & reconciliation' });
    else await screen.findByRole('link', { name: 'API keys' });

    const nav = screen.getByRole('navigation', { name: 'Workspace navigation' });
    const links = within(nav)
      .getAllByRole('link')
      .map((link) => link.textContent);
    expect(links).toEqual(expected);
  },
);

test('team workspace pages enforce role visibility, frozen notices, and always expose CoreApiConnection', async () => {
  vi.stubGlobal('BroadcastChannel', void 0);
  mockTeamApi({ role: 'team_member', status: 'suspended' });
  const { unmount } = renderWithProviders(<TeamUsagePage teamId={teamA} now={1795000000} />);
  expect(
    await screen.findByText(
      'Team-wide usage reconciliation is available to team leaders. Your own team credits are shown in Overview.',
    ),
  ).toBeVisible();
  expect(
    screen.getByText(
      'This team is frozen. Historical usage and credit history remain available for reconciliation.',
    ),
  ).toBeVisible();
  unmount();

  mockTeamApi({ role: 'team_leader', status: 'suspended' });
  renderWithProviders(
    <>
      <TeamOverviewPage
        teamId={teamA}
        now={1795000000}
        actions={{ read: vi.fn(), submit: vi.fn() }}
      />
      <TeamKeysPage
        teamId={teamA}
        apiOrigin="https://api.example.test"
        actions={{ read: vi.fn(), submit: vi.fn() }}
      />
    </>,
  );

  expect(await screen.findByText('75.0000')).toBeVisible();
  expect(screen.getByRole('textbox', { name: 'OpenAI API' })).toHaveValue(
    'https://api.example.test/v1',
  );
  expect(screen.getByRole('textbox', { name: 'Anthropic (Claude) API' })).toHaveValue(
    'https://api.example.test',
  );
  expect(screen.getByRole('button', { name: 'Create API key' })).toBeDisabled();
});

test('team workspace summary links to dedicated workspace and renders billing and members pages', async () => {
  vi.stubGlobal('BroadcastChannel', void 0);
  mockTeamApi({ role: 'team_leader', status: 'active' });

  const { unmount } = renderWithProviders(
    <TeamWorkspace teamId={teamA} now={1795000000} actions={{ read: vi.fn(), submit: vi.fn() }} />,
  );

  const openLink = await screen.findByRole('link', { name: 'Open workspace' });
  expect(openLink).toHaveAttribute('href', `/console/teams/${teamA}`);
  unmount();

  renderWithProviders(
    <>
      <TeamBillingPage teamId={teamA} />
      <TeamMembersPage teamId={teamA} actions={{ read: vi.fn(), submit: vi.fn() }} />
    </>,
  );

  expect(await screen.findByText('No credit history yet.')).toBeVisible();
  expect(await screen.findByRole('tab', { name: 'Members and credits' })).toBeVisible();
  expect(screen.getByRole('tab', { name: 'Sent invitations' })).toBeVisible();
});
