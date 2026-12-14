import { expect, test } from 'vitest';
import { getAuthReturnTo } from '../get-auth-return-to';

test.each([
  '/studio?model=gpt-5&kind=text',
  '/studio?kind=audio&page=2',
  '/studio?kind=video&continuation=123e4567-e89b-42d3-a456-426614174000#studio',
  '/studio?kind=image&showcase=123e4567-e89b-42d3-a456-426614174000',
])('Studio keeps the selected model or draft on sign in for %s', (path) => {
  expect(getAuthReturnTo(path)).toBe(path);
});

test.each([
  '/console',
  '/console/keys',
  '/console/usage?range=30#requests',
  '/console/billing',
  '/console/billing?tab=orders',
  '/console/support',
  '/console/support/new',
  '/console/support/manage',
  '/console/teams',
  '/console/profile',
])('known console return path %s remains an internal navigation target', (path) => {
  expect(getAuthReturnTo(path)).toBe(path);
});

test.each(['/models/minimax-m3-1-flash', '/models/minimax-m3-1-flash?tab=studio#studio'])(
  'B-STUDIO-LOGIN preserves the exact model return route %s after sign in',
  (path) => {
    expect(getAuthReturnTo(path)).toBe(path);
  },
);

test.each([`/oauth/authorize?request=flow_${'a'.repeat(43)}`, '/oauth/device?user_code=ABCD-EFGH'])(
  'removed authorization return path %s falls back to the dashboard',
  (path) => {
    expect(getAuthReturnTo(path)).toBe('/console');
  },
);

test.each([
  undefined,
  null,
  {},
  '',
  'https://attacker.example/console',
  '//attacker.example/console',
  '/\\attacker.example/console',
  '/console\n',
  `/console?next=${String.fromCodePoint(0)}`,
  `/console#${String.fromCodePoint(127)}`,
  '/console/%2e%2e/login',
  '/%2f%2fattacker.example',
  '/login?next=/console',
  '/studio?kind=image&kind=video',
  '/studio?kind=embedding',
  '/studio?constructor=value',
  '/register',
  '/api/user/self',
  '/models/../../console',
  '/models/%2f%2fattacker.example',
  '/models/model/extra',
  '/models',
  '/models/model%00',
  'javascript:alert(1)',
  `/console?${'x'.repeat(2048)}`,
])('untrusted return target %j falls back to the dashboard', (path) => {
  expect(getAuthReturnTo(path)).toBe('/console');
});

test.each([
  '/console/recharges/123e4567-e89b-42d3-a456-426614174000',
  '/console/recharges/123e4567-e89b-42d3-a456-426614174000?returned=1',
  '/console/billing/ledger',
  '/console/support/123e4567-e89b-42d3-a456-426614174000',
  '/console/support/manage/123e4567-e89b-42d3-a456-426614174000',
  '/console/teams/123e4567-e89b-42d3-a456-426614174000',
  '/console/teams/123e4567-e89b-42d3-a456-426614174000/usage',
  '/console/teams/123e4567-e89b-42d3-a456-426614174000/keys',
  '/console/teams/123e4567-e89b-42d3-a456-426614174000/billing',
  '/console/teams/123e4567-e89b-42d3-a456-426614174000/members',
])('a payment or team workspace return must not lose its route during sign in: %s', (path) => {
  expect(getAuthReturnTo(path)).toBe(path);
});

test.each([
  '/console/recharges/not-a-uuid',
  '/console/support/not-a-uuid',
  '/console/support/manage/not-a-uuid',
  '/console/support/123e4567-e89b-42d3-a456-426614174000/extra',
  '/console/recharges/123e4567-e89b-42d3-a456-426614174000/extra',
  '/console/teams/not-a-uuid',
  '/console/teams/123e4567-e89b-42d3-a456-426614174000/unknown',
  '/console/teams/123e4567-e89b-42d3-a456-426614174000/keys/extra',
])('untrusted dynamic console return paths remain blocked: %s', (path) => {
  expect(getAuthReturnTo(path)).toBe('/console');
});

test('creation sign in does not lose the selected model and media kind', () => {
  expect(getAuthReturnTo('/create?model=media-video-v1&kind=video&page=2#studio')).toBe(
    '/create?model=media-video-v1&kind=video&page=2#studio',
  );
});

test('creation sign in rejects the removed model search query', () => {
  expect(getAuthReturnTo('/create?kind=image&search=art')).toBe('/console');
});
