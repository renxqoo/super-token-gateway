import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import { AccountQueryProvider, type AccountQueryIdentity } from '../../../../lib/query';
import { AuthProvider } from '../../../auth';
import { ConsoleAccountProvider } from '../../account';
import { TeamOverviewPage } from '../team-overview-page';

afterEach(() => {
  vi.unstubAllGlobals();
});

const teamId = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
const memberA = 'cccccccc-cccc-4ccc-cccc-cccccccccccc';
const memberB = 'dddddddd-dddd-4ddd-dddd-dddddddddddd';
const owner = { id: '42', issuer: 'https://gateway.example.com' };
const identity: AccountQueryIdentity = { status: 'authenticated', owner, revision: 0 };
const source = { getIdentity: () => identity, subscribe: () => () => {} };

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

const staticRoutes: Record<string, unknown> = {
  capabilities: {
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
  },
  workspace: {
    workspace_type: 'team',
    team_id: teamId,
    name: 'North Studio',
    role: 'team_leader',
    status: 'active',
  },
  account: {
    team_id: teamId,
    team_status: 'active',
    team_version: '1',
    member_id: memberA,
    role: 'team_leader',
    status: 'active',
    version: '1',
    account_provisioned: true,
    available_quota: '250000',
    used_quota: '50000',
    quota_per_usd: '1000000',
  },
  funds: {
    team_id: teamId,
    quota_per_usd: '1000000',
    pool_available_quota: '500000',
    members_available_quota: '250000',
    total_available_quota: '750000',
    members_used_quota: '125000',
  },
};

function mockOverviewChartsApi(
  options: {
    emptyUsage?: boolean;
    trendError?: boolean;
    tokensLeader?: boolean;
    noTrend?: boolean;
    withNames?: boolean;
  } = {},
) {
  const paths: string[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation((request) => {
    const url = new URL(
      request instanceof Request ? request.url : request,
      'https://client.example.com',
    );
    const key = url.pathname.split('/').at(-1) ?? '';
    paths.push(key);
    if (Object.hasOwn(staticRoutes, key)) {
      return Promise.resolve(Response.json({ ok: true, data: staticRoutes[key] }));
    }
    const start = url.searchParams.get('start') ?? '1794395200';
    const end = url.searchParams.get('end') ?? '1795000000';
    if (key === 'usage') {
      return Promise.resolve(
        Response.json({
          ok: true,
          data: {
            team_id: teamId,
            team_status: 'active',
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
            summary: options.emptyUsage
              ? { record_count: '0', charged_quota: '0', input_tokens: '0', output_tokens: '0' }
              : {
                  record_count: '5',
                  charged_quota: '150000',
                  input_tokens: '1200',
                  output_tokens: '800',
                },
            has_records: !options.emptyUsage,
            time_series: !options.noTrend,
            by_model: options.emptyUsage
              ? []
              : [
                  {
                    model: 'gpt-4o',
                    record_count: '3',
                    charged_quota: '100000',
                    input_tokens: '800',
                    output_tokens: '500',
                  },
                  {
                    model: 'claude-sonnet-4',
                    record_count: '2',
                    charged_quota: '50000',
                    input_tokens: '400',
                    output_tokens: '300',
                  },
                ],
            by_member: options.emptyUsage
              ? []
              : [
                  {
                    member_id: memberA,
                    ...(options.withNames ? { display_name: '林安' } : {}),
                    record_count: '3',
                    charged_quota: '100000',
                    input_tokens: options.tokensLeader ? '100' : '800',
                    output_tokens: '500',
                  },
                  {
                    member_id: memberB,
                    record_count: '2',
                    charged_quota: '50000',
                    input_tokens: options.tokensLeader ? '1100' : '400',
                    output_tokens: '300',
                  },
                ],
          },
        }),
      );
    }
    if (key === 'usageTrend') {
      if (options.trendError) {
        return Promise.resolve(
          Response.json({ ok: false, error: { kind: 'timeout' } }, { status: 504 }),
        );
      }
      const mid = String(Math.floor((Number(start) + Number(end)) / 2));
      return Promise.resolve(
        Response.json({
          ok: true,
          data: {
            team_id: teamId,
            start_timestamp: start,
            end_timestamp: end,
            granularity: 'day',
            summary: {
              record_count: '5',
              charged_quota: '150000',
              input_tokens: '1200',
              output_tokens: '800',
            },
            series: [
              {
                start_timestamp: start,
                end_timestamp: mid,
                record_count: '2',
                charged_quota: '50000',
                input_tokens: '400',
                output_tokens: '300',
              },
              {
                start_timestamp: mid,
                end_timestamp: end,
                record_count: '3',
                charged_quota: '100000',
                input_tokens: '800',
                output_tokens: '500',
              },
            ],
          },
        }),
      );
    }
    throw new Error(`Unexpected ${url.pathname}`);
  });
  return paths;
}

test('member usage shows a supplied name and keeps the deep link keyed by member ID', async () => {
  vi.stubGlobal('BroadcastChannel', void 0);
  mockOverviewChartsApi({ withNames: true });
  renderWithProviders(
    <TeamOverviewPage
      teamId={teamId}
      now={1795000000}
      actions={{ read: vi.fn(), submit: vi.fn() }}
    />,
  );
  const memberRegion = within(await screen.findByRole('region', { name: 'Usage by member' }));
  const member = memberRegion.getByRole('link', { name: /林安/ });
  expect(member).toHaveAttribute('href', expect.stringContaining(`#by-member-${memberA}`));
  expect(memberRegion.getByText(memberB)).toBeVisible();
});

test('member ranking follows the chosen metric when the biggest Token user spent less', async () => {
  vi.stubGlobal('BroadcastChannel', void 0);
  mockOverviewChartsApi({ tokensLeader: true });
  const user = userEvent.setup();
  renderWithProviders(
    <TeamOverviewPage
      teamId={teamId}
      now={1795000000}
      actions={{ read: vi.fn(), submit: vi.fn() }}
    />,
  );
  const memberRegion = within(await screen.findByRole('region', { name: 'Usage by member' }));
  const rows = () => memberRegion.getAllByRole('listitem');
  expect(rows()[0]).toHaveTextContent(memberB);
  await user.click(memberRegion.getByRole('button', { name: 'Credits charged' }));
  expect(rows()[0]).toHaveTextContent(memberA);
});

test('team overview renders interactive trend chart, model donut, member comparison chart, and date preset controls', async () => {
  vi.stubGlobal('BroadcastChannel', void 0);
  const paths = mockOverviewChartsApi();
  const user = userEvent.setup();
  renderWithProviders(
    <TeamOverviewPage
      teamId={teamId}
      now={1795000000}
      actions={{ read: vi.fn(), submit: vi.fn() }}
    />,
  );

  const trendRegion = await screen.findByRole('region', { name: 'Token activity' });
  expect(await within(trendRegion).findByRole('img', { name: 'Token activity' })).toBeVisible();
  expect(within(trendRegion).getByText(/Input tokens \(60\.0%\)/)).toBeVisible();
  expect(within(trendRegion).getByText(/Output tokens \(40\.0%\)/)).toBeVisible();

  await user.click(within(trendRegion).getByRole('button', { name: 'Spend' }));
  expect(within(trendRegion).getByRole('button', { name: 'Spend' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await user.click(within(trendRegion).getByRole('button', { name: 'Settled requests' }));
  expect(within(trendRegion).getByRole('button', { name: 'Settled requests' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  const modelRegion = screen.getByRole('region', { name: 'Usage by model' });
  expect(within(modelRegion).getByRole('img', { name: 'Spend by model' })).toBeVisible();
  expect(within(modelRegion).getByText('(66.7%)')).toBeVisible();
  expect(within(modelRegion).getByText('(33.3%)')).toBeVisible();

  const memberRegion = screen.getByRole('region', { name: 'Usage by member' });
  expect(within(memberRegion).getByRole('img', { name: 'Usage by member' })).toBeVisible();
  await user.click(within(memberRegion).getByRole('button', { name: 'Credits charged' }));
  expect(within(memberRegion).getByRole('button', { name: 'Credits charged' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  const usageBefore = paths.filter((item) => item === 'usage').length;
  await user.click(screen.getByRole('button', { name: 'Last 30 days' }));
  expect(paths.filter((item) => item === 'usage').length).toBeGreaterThan(usageBefore);
});

test('team overview with zero usage keeps KPI cards and date controls visible without calling usageTrend', async () => {
  vi.stubGlobal('BroadcastChannel', void 0);
  const paths = mockOverviewChartsApi({ emptyUsage: true });
  renderWithProviders(
    <TeamOverviewPage
      teamId={teamId}
      now={1795000000}
      actions={{ read: vi.fn(), submit: vi.fn() }}
    />,
  );

  for (const name of ['Usage by model', 'Usage by member']) {
    const region = await screen.findByRole('region', { name });
    expect(within(region).getByText('No records')).toBeVisible();
  }
  expect(screen.getByRole('button', { name: 'Last 30 days' })).toBeEnabled();
  expect(screen.getByText('≈ $0.0000 USD')).toBeVisible();
  expect(paths.filter((item) => item === 'usageTrend')).toHaveLength(0);
});

test('a team with recorded settlement and no trend capability still shows member usage', async () => {
  vi.stubGlobal('BroadcastChannel', void 0);
  const paths = mockOverviewChartsApi({ noTrend: true });
  renderWithProviders(
    <TeamOverviewPage
      teamId={teamId}
      now={1795000000}
      actions={{ read: vi.fn(), submit: vi.fn() }}
    />,
  );
  expect(await screen.findByRole('region', { name: 'Usage by member' })).toBeVisible();
  expect(screen.queryByRole('region', { name: 'Token activity' })).not.toBeInTheDocument();
  expect(paths).not.toContain('usageTrend');
});

test('team overview degrades gracefully when usageTrend fails while keeping KPIs and breakdown charts intact', async () => {
  vi.stubGlobal('BroadcastChannel', void 0);
  mockOverviewChartsApi({ trendError: true });
  renderWithProviders(
    <TeamOverviewPage
      teamId={teamId}
      now={1795000000}
      actions={{ read: vi.fn(), submit: vi.fn() }}
    />,
  );

  const trendRegion = await screen.findByRole('region', { name: 'Token activity' });
  expect(await within(trendRegion).findByRole('alert')).toBeVisible();
  expect(screen.getByRole('img', { name: 'Spend by model' })).toBeVisible();
  expect(screen.getByRole('img', { name: 'Usage by member' })).toBeVisible();
});
