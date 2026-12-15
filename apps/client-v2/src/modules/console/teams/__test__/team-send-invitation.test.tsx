import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, expect, test, vi } from 'vitest';
import { testMessages } from '../../../../i18n/testing/messages';
import { AccountQueryProvider, type AccountQueryIdentity } from '../../../../lib/query';
import { AuthProvider } from '../../../auth';
import { TeamSendInvitationButton } from '../team-invitations';
import type { TeamActions } from '../team-operation';

vi.mock('next/navigation', () => ({ usePathname: () => '/en/console/teams' }));

const owner = { id: '42', issuer: 'https://gateway.example.com' };
const teamId = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
const invitationId = 'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb';
const draftKey = JSON.stringify([
  'oneaster-team-operation',
  owner.issuer,
  owner.id,
  `invite:${teamId}`,
]);
const identity: AccountQueryIdentity = { status: 'authenticated', owner, revision: 0 };
const source = { getIdentity: () => identity, subscribe: () => () => {} };

afterEach(() => {
  sessionStorage.removeItem(draftKey);
  vi.unstubAllGlobals();
});

async function openInvitation(actions: TeamActions) {
  vi.stubGlobal('BroadcastChannel', void 0);
  const session = {
    user: { ...owner, username: 'leader', displayName: 'Team leader' },
    accessExpiresAt: Date.now() + 60000,
    sessionExpiresAt: Date.now() + 120000,
  };
  const authenticated = () => Promise.resolve({ ok: true, data: session } as const);
  render(
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={testMessages.en}>
      <AuthProvider
        initialSnapshot={{ status: 'authenticated', session }}
        actions={{
          restore: authenticated,
          login: authenticated,
          logout: () => Promise.resolve({ ok: true, data: null }),
        }}
      >
        <AccountQueryProvider source={source}>
          <TeamSendInvitationButton teamId={teamId} actions={actions} />
        </AccountQueryProvider>
      </AuthProvider>
    </NextIntlClientProvider>,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Send invitation' }));
  const form = within(screen.getByRole('dialog', { name: 'Send invitation' }));
  await user.type(form.getByRole('textbox', { name: 'Username' }), 'AlIcE𠮷');
  await user.type(form.getByRole('textbox', { name: 'Operation note' }), 'Employee invitation');
  return { user, form, confirm: form.getByRole('button', { name: 'Confirm' }) };
}

test('a lost username invitation response can only be retried after checking the original UUID', async () => {
  const submit = vi
    .fn<TeamActions['submit']>()
    .mockResolvedValueOnce({ ok: false, error: { kind: 'network', httpStatus: 502 } })
    .mockResolvedValueOnce({ ok: false, error: { kind: 'forbidden' } })
    .mockImplementationOnce((_, input) =>
      Promise.resolve({
        ok: true,
        data: { operationId: input.operationId, teamId, resourceId: invitationId },
      }),
    );
  const read = vi.fn<TeamActions['read']>().mockResolvedValue({
    ok: false,
    error: { kind: 'business', httpStatus: 404, upstreamCode: 'team_invitation_not_found' },
  });
  const { user, form, confirm } = await openInvitation({ submit, read });
  await user.dblClick(confirm);
  expect(await form.findByRole('status')).toHaveTextContent('outcome is unknown');
  const operationId = submit.mock.calls[0]?.[1].operationId;
  expect(operationId).toMatch(/^[0-9a-f-]{36}$/);
  const input = {
    kind: 'invite',
    teamId,
    operationId,
    username: 'AlIcE𠮷',
    reference: 'Employee invitation',
  };
  expect(submit).toHaveBeenCalledExactlyOnceWith(owner, input);
  expect(form.queryByRole('button', { name: 'Retry the same operation' })).not.toBeInTheDocument();

  await user.click(form.getByRole('button', { name: 'Check operation' }));
  expect(await form.findByRole('alert')).toHaveTextContent('record was not found');
  expect(submit).toHaveBeenCalledTimes(1);
  expect(read).toHaveBeenCalledExactlyOnceWith(owner, input);
  await user.click(form.getByRole('button', { name: 'Retry the same operation' }));
  expect(submit).toHaveBeenNthCalledWith(2, owner, input, true);
  expect(await form.findByRole('status')).toHaveTextContent('outcome is unknown');
  expect(confirm).toBeDisabled();
  await user.click(form.getByRole('button', { name: 'Retry the same operation' }));
  expect(submit).toHaveBeenNthCalledWith(3, owner, input, true);
  expect(screen.queryByRole('dialog', { name: 'Send invitation' })).not.toBeInTheDocument();
  expect(sessionStorage.getItem(draftKey)).toBeNull();
});

test('username invitation unavailable keeps the form editable without switching targets or creating a recovery draft', async () => {
  const submit = vi.fn<TeamActions['submit']>().mockResolvedValue({
    ok: false,
    error: { kind: 'network', httpStatus: 503, upstreamCode: 'team_invitation_unavailable' },
  });
  const read = vi.fn<TeamActions['read']>();
  const { user, form, confirm } = await openInvitation({ submit, read });
  await user.click(confirm);
  expect(await form.findByRole('alert')).toHaveTextContent('This team feature is unavailable.');
  expect(form.getByRole('textbox', { name: 'Username' })).toHaveValue('AlIcE𠮷');
  expect(confirm).toBeEnabled();
  expect(form.queryByRole('button', { name: 'Check operation' })).not.toBeInTheDocument();
  expect(submit).toHaveBeenCalledTimes(1);
  expect(read).not.toHaveBeenCalled();
  expect(sessionStorage.getItem(draftKey)).toBeNull();
});
