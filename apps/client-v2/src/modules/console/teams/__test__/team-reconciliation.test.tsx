import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import { AccountQueryProvider, type AccountQueryIdentity } from '../../../../lib/query';
import { AuthProvider } from '../../../auth';
import { ConsoleAccountProvider } from '../../account';
import { TeamFundingHistory } from '../team-funding-history';
import { TeamKeys } from '../team-keys';
import { TeamUsage } from '../team-usage';

afterEach(() => vi.unstubAllGlobals());

const teamId = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
const memberA = 'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb';
const memberB = 'cccccccc-cccc-4ccc-cccc-cccccccccccc';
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

function spyCsvDownloads() {
  const downloads: { filename: string; blob: Blob }[] = [];
  vi.spyOn(URL, 'createObjectURL').mockImplementation((sourceObject) => {
    if (!(sourceObject instanceof Blob)) throw new Error('Expected Blob');
    downloads.push({ filename: '', blob: sourceObject });
    return 'blob:csv';
  });
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    const latest = downloads.at(-1);
    if (latest) latest.filename = this.download;
  });
  return downloads;
}

test('team usage displays reconciliation KPIs, total tokens, share percentages, tfoot totals, and exports formula-safe CSV', async () => {
  vi.stubGlobal('BroadcastChannel', void 0);
  const now = 1795000000;
  const downloads = spyCsvDownloads();

  vi.spyOn(globalThis, 'fetch').mockImplementation((request) => {
    const url = new URL(
      request instanceof Request ? request.url : request,
      'https://client.example.com',
    );
    if (!url.pathname.endsWith('/usage')) throw new Error(`Unexpected ${url.pathname}`);
    return Promise.resolve(
      Response.json({
        ok: true,
        data: {
          team_id: teamId,
          team_status: 'active',
          team_version: '1',
          start_timestamp: String(now - 7 * 86400),
          end_timestamp: String(now),
          quota_per_usd: '1000000',
          source: {
            name: 'enterprise_settlement_receipts',
            ledger: true,
            refunds_included: false,
            completeness: 'successful_dispatch_results_only',
          },
          summary: {
            record_count: '5',
            charged_quota: '150000',
            input_tokens: '1200',
            output_tokens: '800',
          },
          by_member: [
            {
              member_id: memberA,
              display_name: '林安',
              record_count: '3',
              charged_quota: '100000',
              input_tokens: '900',
              output_tokens: '600',
            },
            {
              member_id: memberB,
              record_count: '2',
              charged_quota: '50000',
              input_tokens: '300',
              output_tokens: '200',
            },
          ],
          has_records: true,
          time_series: false,
          by_model: [
            {
              model: '=EVIL(1)',
              record_count: '5',
              charged_quota: '150000',
              input_tokens: '1200',
              output_tokens: '800',
            },
          ],
        },
      }),
    );
  });

  const user = userEvent.setup();
  renderWithProviders(<TeamUsage teamId={teamId} now={now} teamName="Acme Research" />);

  expect(await screen.findByText('Acme Research')).toBeVisible();
  expect(
    screen.queryByText('Source: settled enterprise receipts (exact ledger)'),
  ).not.toBeInTheDocument();
  expect(screen.queryByRole('group', { name: 'Time zone' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'UTC' })).not.toBeInTheDocument();
  expect(screen.getByText('≈ $0.1500 USD')).toBeVisible();
  expect(screen.getByText('(150,000 Micro credits)')).toBeVisible();
  expect(screen.getAllByText('2,000').length).toBeGreaterThanOrEqual(1);

  const tables = screen.getAllByRole('table');
  expect(tables).toHaveLength(2);
  const [memberTable, modelTable] = tables;
  expect(within(memberTable).getByRole('row', { name: /林安/ })).toHaveTextContent('1,500');
  expect(within(memberTable).getByText(memberB)).toBeVisible();
  expect(within(memberTable).getByText('1,500')).toBeVisible();
  expect(within(memberTable).getByText('66.7%')).toBeVisible();
  expect(within(memberTable).getByText('33.3%')).toBeVisible();
  const memberFoot = memberTable.querySelector('tfoot');
  if (!memberFoot) throw new Error('Missing tfoot');
  expect(memberFoot).toHaveClass('bg-secondary/80', 'font-semibold');
  expect(within(memberFoot).getByText('Total')).toBeVisible();
  expect(within(memberFoot).getByText('15.0000')).toBeVisible();
  expect(within(memberFoot).getByText('2,000')).toBeVisible();
  expect(within(memberFoot).getByText('100.0%')).toBeVisible();

  const modelFoot = modelTable.querySelector('tfoot');
  if (!modelFoot) throw new Error('Missing model tfoot');
  expect(within(modelFoot).getByText('Total')).toBeVisible();
  expect(within(modelFoot).getByText('15.0000')).toBeVisible();

  await user.type(screen.getByRole('textbox', { name: 'Model ID' }), 'gpt-4o');
  await user.click(screen.getByRole('button', { name: 'Apply' }));
  expect(await screen.findByRole('button', { name: 'Reset' })).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Reset' }));
  expect(screen.queryByRole('button', { name: 'Reset' })).not.toBeInTheDocument();

  await user.click(screen.getByRole('button', { name: 'Export by member CSV' }));
  await user.click(screen.getByRole('button', { name: 'Export by model CSV' }));

  expect(downloads).toHaveLength(2);
  const [memberCsv, modelCsv] = await Promise.all(downloads.map((item) => item.blob.text()));
  expect(downloads[0].filename).toMatch(
    /^oneaster_acme-research_by-member_\d{8}-\d{8}_local\.csv$/,
  );
  expect(memberCsv.startsWith('\ufeff')).toBe(true);
  expect(memberCsv).toContain('charged_credits,charge_micro');
  expect(memberCsv).toContain('10.0000,100000');
  expect(memberCsv).toContain('5.0000');
  expect(memberCsv).toContain('1500');
  expect(memberCsv).toContain('66.7%');

  expect(downloads[1].filename).toMatch(/^oneaster_acme-research_by-model_\d{8}-\d{8}_local\.csv$/);
  expect(modelCsv).toContain("'=EVIL(1)");
  expect(modelCsv).toContain('15.0000,150000');
});

test('a deduction does not hide mixed funding history and has its own filter, subtotal, and export kind', async () => {
  vi.stubGlobal('BroadcastChannel', void 0);
  const downloads = spyCsvDownloads();

  vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    Response.json({
      ok: true,
      data: {
        team_id: teamId,
        page: 1,
        page_size: 20,
        has_more: false,
        items: [
          {
            operation_id: '11111111-1111-4111-8111-111111111111',
            team_id: teamId,
            member_id: null,
            kind: 'grant',
            amount_quota: '500000',
            reference: 'Initial pool',
            created_at: '2026-11-20T00:00:00.000Z',
          },
          {
            operation_id: '44444444-4444-4444-8444-444444444444',
            team_id: teamId,
            member_id: null,
            kind: 'deduct',
            amount_quota: '372500',
            reference: 'Pool adjustment',
            created_at: '2026-11-23T10:00:00.000Z',
          },
          {
            operation_id: '22222222-2222-4222-8222-222222222222',
            team_id: teamId,
            member_id: memberA,
            member_username: 'LiN𠮷',
            kind: 'allocate',
            amount_quota: '125000',
            reference: '=CMD()',
            created_at: '2026-11-21T10:00:00.000Z',
          },
          {
            operation_id: '33333333-3333-4333-8333-333333333333',
            team_id: teamId,
            member_id: memberB,
            kind: 'allocate',
            amount_quota: '75000',
            reference: 'Member B budget',
            created_at: '2026-11-22T10:00:00.000Z',
          },
        ],
      },
    }),
  );

  const user = userEvent.setup();
  renderWithProviders(<TeamFundingHistory teamId={teamId} teamName="Acme Research" />);

  expect(await screen.findByText('Initial pool')).toBeVisible();
  const deduction = screen.getByRole('row', { name: /Pool adjustment/ });
  expect(within(deduction).getByRole('cell', { name: 'Deduct credits' })).toBeVisible();
  expect(within(deduction).getAllByRole('cell', { name: '-' })).toHaveLength(2);
  expect(screen.getAllByText('37.2500')).toHaveLength(2);
  const namedRow = screen.getByRole('row', { name: new RegExp(memberA) });
  expect(within(namedRow).getByRole('cell', { name: 'LiN𠮷' })).toBeVisible();
  const legacyRow = screen.getByRole('row', { name: new RegExp(memberB) });
  expect(within(legacyRow).getByRole('cell', { name: '-' })).toBeVisible();
  expect(screen.getAllByText('50.0000').length).toBeGreaterThanOrEqual(2);
  expect(screen.getByText('20.0000')).toBeVisible();
  expect(screen.queryByText('70.0000')).not.toBeInTheDocument();

  await user.click(screen.getByRole('combobox', { name: 'Operation type' }));
  await user.click(await screen.findByRole('option', { name: 'Deduct credits' }));
  expect(screen.getByText('Pool adjustment')).toBeVisible();
  expect(screen.queryByText('Initial pool')).not.toBeInTheDocument();
  expect(screen.queryByText('Member B budget')).not.toBeInTheDocument();
  await user.click(
    screen.getByRole('button', { name: /Export credit history CSV · Page subtotal/ }),
  );
  expect(await downloads[0].blob.text()).toContain(',deduct,,37.2500,372500,Pool adjustment,');

  await user.click(screen.getByRole('combobox', { name: 'Operation type' }));
  await user.click(await screen.findByRole('option', { name: 'Allocate credits' }));
  expect(screen.queryByText('Initial pool')).not.toBeInTheDocument();
  expect(screen.getByText('20.0000')).toBeVisible();

  fireEvent.change(screen.getByRole('searchbox', { name: 'Filter by member ID' }), {
    target: { value: memberA.slice(0, 8) },
  });
  expect(screen.queryByText('Member B budget')).not.toBeInTheDocument();
  expect(screen.getAllByText('12.5000')).toHaveLength(2);

  await user.click(
    screen.getByRole('button', { name: /Export credit history CSV · Page subtotal/ }),
  );

  expect(downloads).toHaveLength(2);
  const csv = await downloads[1].blob.text();
  expect(downloads[1].filename).toMatch(
    /^oneaster_acme-research_credit-history_\d{8}-\d{8}_utc\.csv$/,
  );
  expect(csv).toContain("'=CMD()");
  expect(csv).toContain('12.5000,125000');
  expect(csv).not.toContain('Initial pool');
});

test('team keys displays allowed models and filters loaded keys by name and status', async () => {
  vi.stubGlobal('BroadcastChannel', void 0);
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    Response.json({
      ok: true,
      data: {
        team_id: teamId,
        page: 1,
        page_size: 20,
        has_more: false,
        items: [
          {
            key_id: '44444444-4444-4444-8444-444444444444',
            team_id: teamId,
            member_id: memberA,
            login_user_id: '42',
            name: 'Production gateway',
            models: ['claude-sonnet-4', 'gpt-4o'],
            expires_at: '1893456000',
            status: 'active',
            version: '1',
          },
          {
            key_id: '55555555-5555-4555-8555-555555555555',
            team_id: teamId,
            member_id: memberB,
            login_user_id: '99',
            name: 'Legacy script',
            models: ['gpt-3.5'],
            expires_at: '1893456000',
            status: 'revoked',
            version: '2',
          },
        ],
      },
    }),
  );

  const user = userEvent.setup();
  renderWithProviders(
    <TeamKeys teamId={teamId} actions={{ read: vi.fn(), submit: vi.fn() }} leader={false} />,
  );

  expect(await screen.findByText('claude-sonnet-4, gpt-4o')).toBeVisible();
  expect(screen.getByText('gpt-3.5')).toBeVisible();

  await user.click(screen.getByRole('combobox', { name: 'Filter by key status' }));
  await user.click(await screen.findByRole('option', { name: 'Revoked' }));
  expect(screen.queryByText('Production gateway')).not.toBeInTheDocument();
  expect(screen.getByText('Legacy script')).toBeVisible();

  await user.click(screen.getByRole('combobox', { name: 'Filter by key status' }));
  await user.click(await screen.findByRole('option', { name: 'All statuses' }));
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search keys by name' }), {
    target: { value: 'Production' },
  });
  expect(screen.getByText('Production gateway')).toBeVisible();
  expect(screen.queryByText('Legacy script')).not.toBeInTheDocument();
});

test('team keys hides revoke controls when canWrite is false on frozen or inactive workspaces', async () => {
  vi.stubGlobal('BroadcastChannel', void 0);
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    Response.json({
      ok: true,
      data: {
        team_id: teamId,
        page: 1,
        page_size: 20,
        has_more: false,
        items: [
          {
            key_id: '44444444-4444-4444-8444-444444444444',
            team_id: teamId,
            member_id: memberA,
            login_user_id: '42',
            name: 'Frozen team key',
            models: ['claude-sonnet-4'],
            expires_at: '1893456000',
            status: 'active',
            version: '1',
          },
        ],
      },
    }),
  );
  renderWithProviders(
    <TeamKeys
      teamId={teamId}
      actions={{ read: vi.fn(), submit: vi.fn() }}
      leader
      canWrite={false}
    />,
  );
  expect(await screen.findByText('Frozen team key')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Revoke key' })).not.toBeInTheDocument();
});
