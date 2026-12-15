import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, expect, test, vi } from 'vitest';
import { testMessages } from '../../../../i18n/testing/messages';
import { AccountQueryProvider, type AccountQueryIdentity } from '../../../../lib/query';
import { ConsoleAccountProvider } from '../../account';
import { AuthProvider } from '../../../auth';
import type { TeamActions } from '../team-operation';
import { TeamWorkspaces } from '../index';
import { TeamInvitations } from '../team-invitations';
import { TeamReceivedInvitations } from '../team-received-invitations';

vi.mock('next/navigation', () => ({ usePathname: () => '/en/console/teams' }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const owner = { id: '42', issuer: 'https://gateway.example.com' };
const team = {
  workspace_type: 'team',
  team_id: 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa',
  name: 'Joined team',
  role: 'team_member',
  status: 'active',
};
const invitation = {
  invitation_id: 'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb',
  team_id: team.team_id,
  target_user_id: owner.id,
  status: 'pending',
  version: '1',
  created_at: '2026-11-20T00:00:00Z',
  expires_at: '2030-01-01T00:00:00Z',
};
const pageFields = { page: 1, page_size: 20, has_more: false };
const capabilities = {
  enabled: true,
  workspace_read: true,
  invitations: false,
  funding: false,
  funding_history_read: false,
  member_account_read: false,
  key_management: false,
  enterprise_keys: false,
  enterprise_streaming: false,
  usage: false,
};
const identity: AccountQueryIdentity = { status: 'authenticated', owner, revision: 0 };
const source = { getIdentity: () => identity, subscribe: () => () => {} };

function ok(data: unknown) {
  return Response.json({ ok: true, data });
}

function renderTeamView(view: React.ReactNode, locale = 'en') {
  const session = {
    user: { ...owner, username: 'recipient', displayName: 'Recipient' },
    accessExpiresAt: Date.now() + 60000,
    sessionExpiresAt: Date.now() + 120000,
  };
  render(
    <NextIntlClientProvider locale={locale} timeZone="UTC" messages={testMessages[locale]}>
      <AuthProvider
        initialSnapshot={{ status: 'authenticated', session }}
        actions={{
          restore: () => Promise.resolve({ ok: true, data: session }),
          login: () => Promise.resolve({ ok: true, data: session }),
          logout: () => Promise.resolve({ ok: true, data: null }),
        }}
      >
        <ConsoleAccountProvider account={session.user}>
          <AccountQueryProvider source={source}>{view}</AccountQueryProvider>
        </ConsoleAccountProvider>
      </AuthProvider>
    </NextIntlClientProvider>,
  );
}

test.each([false, true])(
  'confirmation opens the newly joined team and guards stale invitations when existing membership is %s',
  async (existingMembership) => {
    vi.stubGlobal('BroadcastChannel', void 0);
    let joined = false;
    const existingTeam = {
      ...team,
      team_id: 'dddddddd-dddd-4ddd-dddd-dddddddddddd',
      name: 'Existing team',
      role: 'team_leader',
    };
    const existingTeams = existingMembership ? [existingTeam] : [];
    const refresh = Promise.withResolvers<void>();
    const submit = vi.fn<TeamActions['submit']>((_, input) => {
      joined = true;
      return Promise.resolve({
        ok: true,
        data: {
          operationId: input.operationId,
          teamId: team.team_id,
          resourceId: 'cccccccc-cccc-4ccc-cccc-cccccccccccc',
        },
      });
    });
    const read = vi.fn<TeamActions['read']>();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (request) => {
      const url = new URL(
        request instanceof Request ? request.url : request,
        'https://client.example.com',
      );
      const path = url.pathname;
      if (path.endsWith('/capabilities')) return ok({ ...capabilities, invitations: true });
      if (path.endsWith('/workspaces'))
        return ok({
          personal: { workspace_type: 'personal', team_id: null, role: 'owner' },
          teams_available: true,
          teams: { ...pageFields, items: joined ? [...existingTeams, team] : existingTeams },
        });
      if (path.endsWith('/workspace'))
        return ok(url.searchParams.get('teamId') === existingTeam.team_id ? existingTeam : team);
      if (path.endsWith('/received')) {
        if (joined) await refresh.promise;
        return ok({
          ...pageFields,
          items: [joined ? { ...invitation, status: 'accepted', version: '2' } : invitation],
        });
      }
      throw new Error(`Unexpected request to ${path}`);
    });

    const user = userEvent.setup();
    renderTeamView(<TeamWorkspaces now={0} actions={{ submit, read }} />);

    if (existingMembership) await screen.findByRole('heading', { name: existingTeam.name });
    const inbox = await screen.findByRole('region', { name: 'Received invitations' });
    expect(screen.queryByText('You haven’t joined any teams yet.')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Copy username' })).toBeNull();
    await user.click(await within(inbox).findByRole('button', { name: 'Accept invitation' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Confirm' }));

    try {
      expect(await screen.findByRole('heading', { name: 'Joined team' })).toBeVisible();
      expect(within(inbox).getByRole('button', { name: 'Accept invitation' })).toBeDisabled();
      expect(submit).toHaveBeenCalledExactlyOnceWith(owner, {
        kind: 'accept',
        invitationId: invitation.invitation_id,
        version: '1',
        operationId: expect.stringMatching(/^[a-f0-9-]{36}$/),
        reference: expect.stringMatching(/^[a-f0-9-]{36}$/),
      });
      expect(read).not.toHaveBeenCalled();
    } finally {
      refresh.resolve();
    }
    expect(await within(inbox).findByRole('cell', { name: 'Accepted' })).toBeVisible();
    expect(within(inbox).queryByRole('button', { name: 'Accept invitation' })).toBeNull();
  },
);

test.each([
  {
    state: 'the available team list is empty',
    enabled: true,
    teamsAvailable: true,
    message: '尚未加入团队。',
  },
  {
    state: 'team capabilities are disabled',
    enabled: false,
    teamsAvailable: false,
    message: '暂时无法查看团队列表。',
  },
  {
    state: 'the workspaces response reports that teams are unavailable',
    enabled: true,
    teamsAvailable: false,
    message: '暂时无法查看团队列表。',
  },
])('team management shows the expected message when $state', async (scenario) => {
  vi.stubGlobal('BroadcastChannel', void 0);
  vi.spyOn(globalThis, 'fetch').mockImplementation((request) => {
    const url = request instanceof Request ? request.url : request;
    const path = new URL(url, 'https://client.example.com').pathname;
    if (path.endsWith('/capabilities'))
      return Promise.resolve(
        ok({ ...capabilities, enabled: scenario.enabled, workspace_read: scenario.enabled }),
      );
    if (path.endsWith('/workspaces') && scenario.enabled)
      return Promise.resolve(
        ok({
          personal: { workspace_type: 'personal', team_id: null, role: 'owner' },
          teams_available: scenario.teamsAvailable,
          teams: { ...pageFields, items: [] },
        }),
      );
    throw new Error(`Unexpected request to ${path}`);
  });

  renderTeamView(<TeamWorkspaces now={0} actions={{ submit: vi.fn(), read: vi.fn() }} />, 'zh');

  expect(await screen.findByText(scenario.message, { exact: true })).toBeVisible();
  expect(screen.queryByText('-', { exact: true })).toBeNull();
  expect(screen.queryByText('recipient')).toBeNull();
  const unexpected = scenario.teamsAvailable ? '暂时无法查看团队列表。' : '尚未加入团队。';
  expect(screen.queryByText(unexpected, { exact: true })).not.toBeInTheDocument();
});

test('empty team management offers the signed-in username for an invitation instead of a lone dash', async () => {
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('BroadcastChannel', void 0);
  vi.spyOn(globalThis, 'fetch').mockImplementation((request) => {
    const path = new URL(
      request instanceof Request ? request.url : request,
      'https://client.example.com',
    ).pathname;
    if (path.endsWith('/capabilities'))
      return Promise.resolve(ok({ ...capabilities, invitations: true }));
    if (path.endsWith('/workspaces'))
      return Promise.resolve(
        ok({
          personal: { workspace_type: 'personal', team_id: null, role: 'owner' },
          teams_available: true,
          teams: { ...pageFields, items: [] },
        }),
      );
    if (path.endsWith('/received')) return Promise.resolve(ok({ ...pageFields, items: [] }));
    throw new Error('Unexpected team endpoint');
  });
  const user = userEvent.setup();
  renderTeamView(<TeamWorkspaces now={0} actions={{ submit: vi.fn(), read: vi.fn() }} />, 'zh');
  expect(await screen.findByRole('heading', { name: '尚未加入团队。' })).toBeVisible();
  expect(screen.getByText('recipient')).toBeVisible();
  expect(screen.queryByText('-', { exact: true })).toBeNull();
  await user.click(screen.getByRole('button', { name: '复制用户名' }));
  expect(await navigator.clipboard.readText()).toBe('recipient');
});

test.each(['sent', 'received'] as const)(
  '%s team invitations show expiry on the local calendar across midnight',
  async (list) => {
    vi.stubGlobal('BroadcastChannel', void 0);
    vi.stubEnv('TZ', 'America/New_York');
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      ok({ ...pageFields, team_id: team.team_id, items: [invitation] }),
    );
    const actions = { read: vi.fn(), submit: vi.fn() };
    renderTeamView(
      list === 'sent' ? (
        <TeamInvitations actions={actions} teamId={team.team_id} canWrite={false} />
      ) : (
        <TeamReceivedInvitations actions={actions} onAccepted={() => {}} />
      ),
    );
    expect(
      await screen.findByText(list === 'sent' ? 'Dec 31, 2029' : '12/31/2029 19:00'),
    ).toBeVisible();
  },
);
