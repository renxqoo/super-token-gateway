import { expect, test, vi } from 'vitest';
import type { ConsoleRequest } from '../../service/server';
import { readTeam, writeTeam } from '../server';

const teamId = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
const invitationId = 'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb';
const operationId = 'cccccccc-cccc-4ccc-cccc-cccccccccccc';
const memberId = 'dddddddd-dddd-4ddd-dddd-dddddddddddd';
const invitation = {
  invitation_id: invitationId,
  team_id: teamId,
  target_user_id: '19',
  status: 'pending',
  version: '1',
  created_at: '2026-11-24T09:00:00Z',
  updated_at: '2026-11-24T09:00:00Z',
  expires_at: '2026-12-01T09:00:00Z',
};
const reference = 'Employee invitation';
const invite = { kind: 'invite', teamId, operationId, username: 'Alice', reference };
const sentPath = `/oneaster/v1/teams/${teamId}/invitations`;
const receivedDetail = `/oneaster/v1/teams/received-invitations/${invitationId}`;

test.each([
  { targetUsername: 'LiN𠮷', expected: 'LiN𠮷' },
  { targetUsername: null, expected: null },
  { targetUsername: 'LiN\u0000', expected: null },
])(
  'sent invitations preserve a usable username and tolerate an unavailable one $targetUsername',
  async ({ targetUsername, expected }) => {
    const request = vi.fn<ConsoleRequest>().mockResolvedValue({
      ok: true,
      data: {
        team_id: teamId,
        items: [{ ...invitation, target_username: targetUsername }],
        page: 1,
        page_size: 20,
        has_more: false,
      },
    });

    expect(await readTeam(request, 'invitations', { teamId, page: 1 })).toMatchObject({
      ok: true,
      data: { items: [{ target_user_id: '19', target_username: expected }] },
    });
  },
);

test('an unavailable invitation detail leaves acceptance unattempted and eligible for a fresh confirmation', async () => {
  const request = vi
    .fn<ConsoleRequest>()
    .mockResolvedValue({ ok: false, error: { kind: 'timeout' } });
  expect(
    await writeTeam(request, {
      kind: 'accept',
      invitationId,
      version: '1',
      operationId,
      reference,
    }),
  ).toEqual({
    ok: false,
    error: { kind: 'timeout' },
    writeAttempted: false,
  });
  expect(request).toHaveBeenCalledExactlyOnceWith({ path: receivedDetail });
});

function inviteReceipt(targetUsername: string, reused = false) {
  return {
    ok: true,
    data: {
      operation_id: operationId,
      kind: 'invite',
      target_username: targetUsername,
      reference,
      invitation,
      reused,
    },
  } as const;
}

test('a case-sensitive username with Go whitespace sends only the normalized username and keeps its Unicode form', async () => {
  const username = `A\u0301${'𠮷'.repeat(17)}\uFEFF`;
  const request = vi.fn<ConsoleRequest>().mockResolvedValueOnce(inviteReceipt(username));
  request.mockResolvedValue({ ok: true, data: invitation });
  expect(await writeTeam(request, { ...invite, username: `\u0085${username}\u00a0` })).toEqual({
    ok: true,
    data: { operationId, teamId, resourceId: invitationId },
  });
  expect(request).toHaveBeenNthCalledWith(1, {
    path: sentPath,
    method: 'POST',
    idempotencyKey: operationId,
    body: { target_username: username, reference },
  });
});

test.each([
  { username: '\u0085\u00a0' },
  { username: '𠮷'.repeat(21) },
  { username: 'Ali\u0085ce' },
  { username: 'Ali\uD800ce' },
  { userId: '19' },
  { expected_version: '1' },
])('rejects an invalid username or mixed invitation fields %j before sending', async (fields) => {
  const request = vi.fn<ConsoleRequest>();
  expect(await writeTeam(request, { ...invite, ...fields })).toEqual({
    ok: false,
    error: { kind: 'validation' },
  });
  expect(request).not.toHaveBeenCalled();
});

test('an invitation receipt for a different case is treated as an unknown write result', async () => {
  const request = vi.fn<ConsoleRequest>().mockResolvedValue(inviteReceipt('alice'));
  expect(await writeTeam(request, invite)).toEqual({
    ok: false,
    error: { kind: 'invalid-response' },
  });
});

test('checking a historical username invite also reads the current invitation without resubmitting', async () => {
  const request = vi
    .fn<ConsoleRequest>()
    .mockResolvedValueOnce(inviteReceipt('Alice', true))
    .mockResolvedValueOnce({ ok: true, data: { ...invitation, status: 'revoked', version: '2' } });
  expect(await writeTeam(request, invite, 'check')).toEqual({
    ok: true,
    data: { operationId, teamId, resourceId: invitationId },
  });
  expect(request.mock.calls).toEqual([
    [{ path: `/oneaster/v1/teams/invitation-operations/${operationId}` }],
    [{ path: `${sentPath}/${invitationId}` }],
  ]);
});

test.each(['accept', 'revokeInvitation'] as const)(
  '%s refreshes the invitation and rejects a stale pending list entry before writing',
  async (kind) => {
    const request = vi.fn<ConsoleRequest>().mockResolvedValue({
      ok: true,
      data: { ...invitation, status: 'accepted', version: '2' },
    });
    expect(
      await writeTeam(request, {
        kind,
        ...(kind === 'revokeInvitation' ? { teamId } : {}),
        invitationId,
        operationId,
        version: '1',
        reference,
      }),
    ).toMatchObject({ ok: false, error: { httpStatus: 409 } });
    expect(request).toHaveBeenCalledExactlyOnceWith({
      path: kind === 'accept' ? receivedDetail : `${sentPath}/${invitationId}`,
    });
  },
);

test('accept reads the pending version, sends an independent operation, and refreshes current detail', async () => {
  const accepted = { ...invitation, status: 'accepted', version: '2' };
  const request = vi
    .fn<ConsoleRequest>()
    .mockResolvedValueOnce({ ok: true, data: invitation })
    .mockResolvedValueOnce({
      ok: true,
      data: {
        operation_id: operationId,
        reference,
        invitation: accepted,
        member: {
          member_id: memberId,
          team_id: teamId,
          role: 'team_member',
          status: 'active',
          version: '1',
        },
        initial_quota: '0',
        reused: false,
      },
    })
    .mockResolvedValueOnce({ ok: true, data: accepted });
  expect(
    await writeTeam(request, {
      kind: 'accept',
      invitationId,
      version: '1',
      operationId,
      reference,
    }),
  ).toEqual({
    ok: true,
    data: { operationId, teamId, resourceId: memberId },
  });
  expect(request.mock.calls).toEqual([
    [{ path: receivedDetail }],
    [
      {
        path: `${receivedDetail}/accept`,
        method: 'POST',
        idempotencyKey: operationId,
        body: { expected_version: '1', reference },
      },
    ],
    [{ path: receivedDetail }],
  ]);
});
