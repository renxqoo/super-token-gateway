import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { expect, test, vi } from 'vitest';
import { AccountQueryProvider, type AccountQueryIdentity } from '../../../../lib/query';
import type { AuthResult } from '../../../auth';
import type { TeamMutation, TeamReceipt } from '../team-contract';
import { useTeamOperation, useTeamPending, type TeamActions } from '../team-operation';

const teamId = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
const operationId = 'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb';
const resourceId = 'cccccccc-cccc-4ccc-cccc-cccccccccccc';
const resource = `key:create:${teamId}`;
const operation: TeamMutation = {
  kind: 'createKey',
  teamId,
  operationId,
  name: 'Team automation',
  models: ['gpt-example'],
  expiresAt: '1797000000',
};
const identity: AccountQueryIdentity = {
  status: 'authenticated',
  owner: { id: '42', issuer: 'https://gateway.example.com' },
  revision: 0,
};
const source = {
  getIdentity: () => identity,
  subscribe: () => () => {},
};

function Editor({
  actions,
  completed,
}: {
  actions: TeamActions;
  completed: (result: TeamReceipt) => void;
}) {
  const result = useTeamOperation(actions, resource, { onDone: completed, onConflict: () => {} });
  return (
    <>
      <button disabled={result.pending} onClick={() => result.submit(operation)}>
        Create
      </button>
      {result.pending && <button onClick={() => result.check()}>Check original operation</button>}
    </>
  );
}

function Fixture({
  actions,
  completed,
}: {
  actions: TeamActions;
  completed: (result: TeamReceipt) => void;
}) {
  const [open, setOpen] = useState(true);
  const pending = useTeamPending(teamId);
  return (
    <>
      <button onClick={() => setOpen(false)}>Close form</button>
      {pending.length > 0 && (
        <button onClick={() => setOpen(true)}>Recover pending operation</button>
      )}
      {open && <Editor actions={actions} completed={completed} />}
    </>
  );
}

test('closing the key form before a successful response keeps the operation recoverable without storing the secret', async () => {
  const { promise, resolve } = Promise.withResolvers<AuthResult<TeamReceipt>>();
  const secret = `oatk_${resourceId}_${'a'.repeat(43)}`;
  const submit = vi.fn<TeamActions['submit']>().mockReturnValue(promise);
  const read = vi.fn<TeamActions['read']>().mockResolvedValue({
    ok: true,
    data: { operationId, teamId, resourceId },
  });
  const completed = vi.fn<(result: TeamReceipt) => void>();
  render(
    <AccountQueryProvider source={source}>
      <Fixture actions={{ read, submit }} completed={completed} />
    </AccountQueryProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Create' }));
  await screen.findByRole('button', { name: 'Recover pending operation' });
  fireEvent.click(screen.getByRole('button', { name: 'Close form' }));
  await act(async () => {
    resolve({ ok: true, data: { operationId, teamId, resourceId, secret } });
    await promise;
  });

  expect(completed).not.toHaveBeenCalled();
  const recover = screen.getByRole('button', { name: 'Recover pending operation' });
  expect(
    [...Array(sessionStorage.length).keys()]
      .map((index) => sessionStorage.getItem(sessionStorage.key(index) ?? ''))
      .join(''),
  ).not.toContain(secret);
  fireEvent.click(recover);
  fireEvent.click(screen.getByRole('button', { name: 'Check original operation' }));
  await waitFor(() =>
    expect(completed).toHaveBeenCalledExactlyOnceWith({ operationId, teamId, resourceId }),
  );
  expect(submit).toHaveBeenCalledTimes(1);
  expect(read).toHaveBeenCalledExactlyOnceWith(identity.owner, operation);
  expect(
    screen.queryByRole('button', { name: 'Recover pending operation' }),
  ).not.toBeInTheDocument();
});
