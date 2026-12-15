import { expect, test } from 'vitest';
import { realPreviewCookie } from '../../../e2e/real/preview-requests';

const token = 'a'.repeat(43);
const header = `oneaster.content-preview=${token}; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=300`;

test('preview cookies retain the scoped server flags when transferred into the browser', () => {
  const cookie = realPreviewCookie({
    response: { headers: { get: () => header } },
    grant: token,
    appOrigin: 'https://app.example',
  });
  expect(cookie).toMatchObject({
    name: 'oneaster.content-preview',
    value: token,
    url: 'https://app.example',
    secure: true,
    httpOnly: true,
    sameSite: 'Lax',
  });
  expect(cookie.expires).toBeGreaterThan(Math.floor(Date.now() / 1000));
});

test.each([
  header.replace('HttpOnly; ', ''),
  header.replace('SameSite=Lax', 'SameSite=None'),
  header.replace('Path=/', 'Path=/admin'),
  header.replace('Secure; ', ''),
  header.replace('Max-Age=300', 'Max-Age=601'),
  header.replace('Max-Age=300', 'Max-Age=0'),
  `${header}; Domain=other.example`,
  header.replace(token, 'another-value'),
])('invalid cookie flags or bindings are rejected without echoing the cookie', (value) => {
  try {
    realPreviewCookie({
      response: { headers: { get: () => value } },
      grant: token,
      appOrigin: 'https://app.example',
    });
    throw new Error('Expected cookie rejection');
  } catch (error) {
    expect(String(error)).toContain('required scoped cookie');
    expect(String(error)).not.toContain(token);
  }
});
