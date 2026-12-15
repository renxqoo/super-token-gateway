import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import { AccountQueryProvider, type AccountQueryIdentity } from '../../../../lib/query';
import { AuthProvider } from '../../../auth';
import { ConsoleAccountProvider } from '../../account';
import { TeamKeyCreate } from '../team-key-create';
import type { TeamActions } from '../team-operation';

const teamId = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
const owner = { id: '42', issuer: 'https://gateway.example.com' };
const identity: AccountQueryIdentity = { status: 'authenticated', owner, revision: 0 };
const source = { getIdentity: () => identity, subscribe: () => () => {} };

beforeEach(() => {
  vi.stubGlobal('BroadcastChannel', void 0);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function renderTeamCreate(actions: TeamActions, onDone = vi.fn(), onClose = vi.fn()) {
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
          <AccountQueryProvider source={source}>
            <TeamKeyCreate teamId={teamId} actions={actions} onClose={onClose} onDone={onDone} />
          </AccountQueryProvider>
        </ConsoleAccountProvider>
      </AuthProvider>
    </ConsoleTestProvider>,
  );
}

test('whitespace-only names keep the enterprise key form from submitting', () => {
  const submit = vi.fn<TeamActions['submit']>();
  const read = vi.fn<TeamActions['read']>();
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({ ok: true, data: [{ id: 'openai/gpt-4.1', available: true }] }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      ),
    ),
  );
  renderTeamCreate({ submit, read });
  const dialog = screen.getByRole('dialog', { name: 'Create an API key' });
  fireEvent.change(within(dialog).getByLabelText('Key name'), { target: { value: '   ' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Create API key' }));

  expect(within(dialog).getByRole('alert')).toHaveTextContent('Enter a key name.');
  expect(submit).not.toHaveBeenCalled();
});

test('a non-empty name alone submits the all-models and perpetual options and shows a backend rejection', async () => {
  const submit = vi.fn<TeamActions['submit']>().mockResolvedValue({
    ok: false,
    error: { kind: 'business', httpStatus: 400, upstreamCode: 'invalid_team_key_request' },
  });
  const read = vi.fn<TeamActions['read']>();
  const onDone = vi.fn();
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ ok: true, data: [] })));
  renderTeamCreate({ submit, read }, onDone);

  fireEvent.change(screen.getByLabelText('Key name'), {
    target: { value: '  Team integration  ' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Create API key' }));

  expect(submit).toHaveBeenCalledExactlyOnceWith(identity.owner, {
    kind: 'createKey',
    teamId,
    operationId: expect.any(String),
    name: 'Team integration',
    models: [],
    expiresAt: 'never',
  });
  expect(await screen.findByRole('alert')).toHaveTextContent('The request could not be completed.');
  expect(onDone).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'Create API key' })).toBeEnabled();
});

const localUnixEpoch = new Date(-new Date(0).getTimezoneOffset() * 60000)
  .toISOString()
  .slice(0, 16);

test.each([
  { scenario: 'blank', expiry: '' },
  { scenario: 'equal to the Unix epoch', expiry: localUnixEpoch },
])('a custom expiry $scenario does not submit the perpetual option', async ({ expiry }) => {
  const submit = vi.fn<TeamActions['submit']>().mockResolvedValue({
    ok: false,
    error: { kind: 'business', httpStatus: 400 },
  });
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ ok: true, data: [] })));
  renderTeamCreate({ submit, read: vi.fn<TeamActions['read']>() });

  fireEvent.change(screen.getByLabelText('Key name'), { target: { value: 'Custom expiry' } });
  fireEvent.click(screen.getByRole('button', { name: 'Custom' }));
  fireEvent.change(screen.getByLabelText('Expiration'), { target: { value: expiry } });
  fireEvent.click(screen.getByRole('button', { name: 'Create API key' }));

  expect(submit).toHaveBeenCalledExactlyOnceWith(identity.owner, {
    kind: 'createKey',
    teamId,
    operationId: expect.any(String),
    name: 'Custom expiry',
    models: [],
  });
  expect(await screen.findByRole('alert')).toBeVisible();
});

test('submits a long name, more than 50 selected models and a distant expiry for backend validation', async () => {
  const submit = vi.fn<TeamActions['submit']>().mockResolvedValue({
    ok: true,
    data: { operationId: 'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb', teamId, resourceId: '1' },
  });
  const read = vi.fn<TeamActions['read']>();
  const onDone = vi.fn();
  const ids = Array.from({ length: 51 }, (_, index) => `test/model-${index + 1}`);
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValue(
        Response.json({ ok: true, data: ids.map((id) => ({ id, available: true })) }),
      ),
  );
  renderTeamCreate({ submit, read }, onDone);
  const name = 'Enterprise workflow '.repeat(12).trim();
  fireEvent.change(screen.getByLabelText('Key name'), { target: { value: name } });
  await screen.findByRole('checkbox', { name: 'test/model-51' });
  fireEvent.click(screen.getByRole('checkbox', { name: 'Select all' }));
  fireEvent.click(screen.getByRole('button', { name: 'Custom' }));
  const expiry = '2099-06-15T17:30';
  fireEvent.change(screen.getByLabelText('Expiration'), { target: { value: expiry } });
  fireEvent.click(screen.getByRole('button', { name: 'Create API key' }));
  await waitFor(() => expect(onDone).toHaveBeenCalledOnce());
  expect(submit).toHaveBeenCalledExactlyOnceWith(
    identity.owner,
    expect.objectContaining({
      kind: 'createKey',
      teamId,
      name,
      models: expect.arrayContaining(ids),
      expiresAt: String(new Date(2099, 5, 15, 17, 30).getTime() / 1000),
    }),
  );
});

test('submits a credential-like name without saving it as a pending operation in session storage', async () => {
  const name = 'sk-example-user-input';
  const result = { ok: false, error: { kind: 'business', httpStatus: 400 } } as const;
  const response = Promise.withResolvers<typeof result>();
  const submit = vi.fn<TeamActions['submit']>().mockReturnValue(response.promise);
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ ok: true, data: [] })));
  renderTeamCreate({ submit, read: vi.fn<TeamActions['read']>() });
  fireEvent.change(screen.getByLabelText('Key name'), { target: { value: name } });
  fireEvent.click(screen.getByRole('button', { name: 'Create API key' }));

  expect(submit).toHaveBeenCalledExactlyOnceWith(identity.owner, expect.objectContaining({ name }));
  const storedValues = Array.from({ length: sessionStorage.length }, (_, index) =>
    sessionStorage.getItem(sessionStorage.key(index) ?? ''),
  );
  expect(storedValues.join('')).not.toContain(name);
  response.resolve(result);
  await screen.findByRole('alert');
});
