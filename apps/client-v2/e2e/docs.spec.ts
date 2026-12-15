import { expect, test } from './support/browser-fixture';

test('pilot: the English documentation address opens the external site', async ({ page }) => {
  const target = 'https://docs.oneaster.ai/en';
  await page.route('https://docs.oneaster.ai/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<title>OneAster documentation</title>' }),
  );
  await page.goto('/en/docs');
  await expect(page).toHaveURL(target);
});

test('pilot: llms publishes the model index and documentation without authentication or locale redirects', async ({
  request,
}) => {
  const preferences: Record<string, string>[] = [
    {},
    { cookie: 'oneaster.locale=ar', 'accept-language': 'zh-CN' },
  ];
  const [body] = await Promise.all(
    preferences.map(async (headers) => {
      const response = await request.get('/llms.txt', { maxRedirects: 0, headers });
      expect(response.status()).toBe(200);
      expect(response.headers()['content-type']).toBe('text/plain; charset=utf-8');
      expect(response.headers().location).toBeUndefined();
      expect(response.headers()['set-cookie']).toBeUndefined();
      const text = await response.text();
      expect(text).toContain('/pricing?pricing=full#model-rates');
      expect(text).not.toContain('/#pricing');
      return text;
    }),
  );
  expect(body).toContain('https://docs.oneaster.ai/en');
  expect(body).toContain('https://docs.oneaster.ai/llms.txt');
  expect(body).toContain('/models/minimax-m3-1-flash');
  expect(body).not.toMatch(/https?:\/\/[^\s>]*(?:\/en)?\/docs(?:[/>?#]|$)/);
  const head = await request.head('/llms.txt', { maxRedirects: 0 });
  expect(head.status()).toBe(200);
  expect(head.headers()['content-type']).toBe('text/plain; charset=utf-8');
  expect(await head.text()).toBe('');
});
