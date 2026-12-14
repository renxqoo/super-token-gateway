import { expect, it } from 'vitest';
import { isRecord } from '../../../../lib/validation';
import { parseAuthBundle } from '../parse-auth-bundle.server';
import { bundle, now, session, user } from '../../testing/auth-fixtures.server';
async function parse(response: Response) {
  const body: unknown = await response.json();
  if (!isRecord(body)) throw new Error('Invalid fixture');
  return parseAuthBundle(
    { data: body.data, headers: response.headers, status: response.status },
    now,
  );
}
it('projects native access, session lifetime and refresh without promoting a supplied issuer', async () => {
  const { issuer: _issuer, ...safeUser } = session.user;
  expect(await parse(bundle())).toEqual({ ok: true, data: { ...session, user: safeUser } });
});
it.each([7, '9007199254740993'])('preserves exact supported IDs %s', async (id) => {
  expect(await parse(bundle({ user: { ...user, id } }))).toMatchObject({
    ok: true,
    data: { user: { id: String(id) } },
  });
});
it.each([
  { access_token: '' },
  { access_token: 'oas_old-token' },
  { access_token: 'bad token' },
  { access_token: 'a'.repeat(4097) },
  { token_type: 'Basic' },
  { access_expires_at: now / 1000 },
  { access_expires_at: '2027-01-01' },
  { access_expires_at: 1.1 },
  { session: null },
  { session: { sid: '', expires_at: now / 10000000 } },
  { session: { sid: 'sid', expires_at: now / 1000 } },
  { user: null },
  ...[0, '0', '01', '-1', 9007199254740992, '9223372036854775808'].map((id) => ({
    user: { ...user, id },
  })),
  ...['', '😀'.repeat(21), 'aster\n'].map((username) => ({ user: { ...user, username } })),
])('rejects malformed native bundle %j', async (change) => {
  expect(await parse(bundle(change))).toEqual({ ok: false, error: { kind: 'invalid-response' } });
});
it.each(['', 'new_api_refresh=secret; Path=/', 'new_api_refresh=bad token; HttpOnly'])(
  'requires a bounded HttpOnly refresh credential %s',
  async (cookie) => {
    const response = bundle();
    response.headers.set('set-cookie', cookie);
    expect(await parse(response)).toMatchObject({ ok: false, error: { kind: 'invalid-response' } });
  },
);
it('rejects duplicate refresh cookie ambiguity', async () => {
  const response = bundle();
  response.headers.append('set-cookie', 'new_api_refresh=other; HttpOnly');
  expect(await parse(response)).toMatchObject({ ok: false });
});
it('does not promote an unverified login issuer', async () => {
  const result = await parse(bundle({ user: { ...user, issuer: 'https://unverified.example' } }));
  expect(result).toMatchObject({ ok: true });
  if (result.ok) expect(result.data.user).not.toHaveProperty('issuer');
});

it('honors the shorter session lifetime when native JWT expiry extends beyond it', async () => {
  const result = await parse(bundle({ session: { sid: 'sid', expires_at: (now + 60000) / 1000 } }));
  expect(result).toMatchObject({
    ok: true,
    data: { accessExpiresAt: now + 60000, sessionExpiresAt: now + 60000 },
  });
});
