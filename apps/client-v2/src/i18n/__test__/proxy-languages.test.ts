import createMiddleware from 'next-intl/middleware';
import { NextRequest, NextResponse } from 'next/server';
import { beforeEach, expect, test, vi } from 'vitest';
import { getInterfaceLanguages } from '../server';
import { ContentReadError } from '../../lib/content/server';
import proxy from '../../proxy';

vi.mock('../server', () => ({ getInterfaceLanguages: vi.fn() }));
vi.mock('next-intl/middleware', { spy: true });

test.each([
  ['/docs', 'https://docs.oneaster.ai/'],
  ['/docs/getting-started', 'https://docs.oneaster.ai/'],
  ['/en/docs', 'https://docs.oneaster.ai/en'],
  ['/zh/docs/getting-started', 'https://docs.oneaster.ai/cn'],
  ['/zh-TW/docs/nested/page', 'https://docs.oneaster.ai/zh-TW'],
])(
  'regression: documentation address %s leaves the site even when CMS is unavailable',
  async (path, target) => {
    vi.mocked(getInterfaceLanguages).mockRejectedValue(new Error('CMS unavailable'));
    const response = await proxy(new NextRequest(`https://oneaster.test${path}`));
    expect(response.status).toBe(308);
    expect(response.headers.get('location')).toBe(target);
  },
);

beforeEach(() => {
  vi.mocked(getInterfaceLanguages).mockResolvedValue({
    defaultLocale: 'it',
    locales: [
      { code: 'it', label: 'Italiano', shortLabel: 'IT', htmlLang: 'it', direction: 'ltr' },
      { code: 'fa', label: 'فارسی', shortLabel: 'FA', htmlLang: 'fa', direction: 'rtl' },
    ],
  });
});

test('an unprefixed model path stays English with a different CMS default and browser preference', async () => {
  const response = await proxy(
    new NextRequest('https://oneaster.test/models', {
      headers: { cookie: 'oneaster.locale=fa', 'accept-language': 'it' },
    }),
  );
  expect(response.headers.get('location')).toBeNull();
  expect(response.headers.get('x-middleware-rewrite')).toBe('https://oneaster.test/en/models');
});

test('the English homepage does not wait for a CMS language lookup before routing', async () => {
  vi.mocked(getInterfaceLanguages).mockRejectedValue(new Error('CMS lookup is unavailable'));
  const response = await proxy(
    new NextRequest('https://oneaster.test/?campaign=models', {
      headers: { cookie: 'oneaster.locale=fa', 'accept-language': 'fa' },
    }),
  );
  expect(response.headers.get('x-middleware-rewrite')).toBe(
    'https://oneaster.test/en?campaign=models',
  );
  expect(getInterfaceLanguages).not.toHaveBeenCalled();
});

test('a CMS-only explicit locale beats an unavailable preference cookie', async () => {
  const response = await proxy(
    new NextRequest('https://oneaster.test/fa/models/example-model', {
      headers: { cookie: 'oneaster.locale=en', 'accept-language': 'en' },
    }),
  );
  expect(response.status).toBe(200);
  expect(response.headers.get('x-middleware-request-x-next-intl-locale')).toBe('fa');
  expect(response.headers.get('location')).toBeNull();
});

test('render recovery uses the actual requested address instead of an inbound path header', async () => {
  const response = await proxy(
    new NextRequest('https://oneaster.test/fa/models/example-model?catalog=%2Fmodels', {
      headers: { 'x-oneaster-request-path': '//other.test/stolen' },
    }),
  );
  expect(response.headers.get('x-middleware-request-x-oneaster-request-path')).toBe(
    '/fa/models/example-model?catalog=%2Fmodels',
  );
  expect(response.headers.get('x-oneaster-request-path')).toBeNull();
});

test.each([
  [{ 'x-oneaster-request-kind': 'navigation' }, 'document'],
  [{ rsc: '1', 'x-oneaster-request-kind': 'document' }, 'navigation'],
])(
  'navigation hints are derived from the actual request rather than a forged internal marker',
  async (headers, expected) => {
    const response = await proxy(
      new NextRequest('https://oneaster.test/fa/models/example-model', { headers }),
    );
    expect(response.headers.get('x-middleware-request-x-oneaster-request-kind')).toBe(expected);
    expect(response.headers.get('x-oneaster-request-kind')).toBeNull();
  },
);

test('Next dynamic rendering control flow is not hidden as a CMS availability response', async () => {
  const dynamic = Object.assign(new Error('Framework dynamic request'), {
    digest: 'DYNAMIC_SERVER_USAGE',
  });
  vi.mocked(getInterfaceLanguages).mockRejectedValue(dynamic);
  await expect(proxy(new NextRequest('https://oneaster.test/models'))).rejects.toBe(dynamic);
});

function previewRequest(path = '/fa/models/example-model') {
  const request = new NextRequest(`https://oneaster.test${path}`);
  request.cookies.set('oneaster.content-preview', 'opaque-preview-cookie');
  return request;
}

test.each(['/assets/home-v2/mountain-clouds.mp4'])(
  'published media assets load without a CMS language publication: %s',
  async (path) => {
    vi.mocked(getInterfaceLanguages).mockClear();
    vi.mocked(getInterfaceLanguages).mockRejectedValue(new Error('CMS unavailable'));
    const response = await proxy(new NextRequest(`https://oneaster.test${path}`));
    expect(response.status).toBe(200);
    expect(response.headers.get('x-middleware-next')).toBe('1');
    expect(response.headers.get('location')).toBeNull();
    expect(getInterfaceLanguages).not.toHaveBeenCalled();
  },
);

function expectPreviewPrivacy(response: Response) {
  expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  expect(response.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
  expect(response.headers.get('Referrer-Policy')).toBe('no-referrer');
}

test('canonical model responses carrying a preview cookie receive HTTP privacy headers', async () => {
  const response = await proxy(previewRequest());
  expect(response.status).toBe(200);
  expect(response.headers.get('x-middleware-request-x-next-intl-locale')).toBe('fa');
  expectPreviewPrivacy(response);
});

test.each([
  ['RSC, Next-Router-State-Tree', 'RSC, Next-Router-State-Tree'],
  ['RSC, cookie', 'RSC, cookie'],
  ['*', '*'],
])('preview rewrites preserve routing and existing Vary semantics: %s', async (vary, expected) => {
  const rewrite = NextResponse.rewrite('https://oneaster.test/internal/models/example-model', {
    headers: { Vary: vary, 'X-Routing-Context': 'published-locale' },
  });
  vi.mocked(createMiddleware).mockReturnValueOnce(() => rewrite);
  const response = await proxy(previewRequest('/it/models/example-model'));
  expect(response.headers.get('x-middleware-rewrite')).toBe(
    'https://oneaster.test/internal/models/example-model',
  );
  expect(response.headers.get('X-Routing-Context')).toBe('published-locale');
  expect(response.headers.get('Vary')).toBe(expected);
  expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  expect(response.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
  expect(response.headers.get('Referrer-Policy')).toBe('no-referrer');
});

test('a CMS routing failure for a preview model retains all HTTP privacy headers', async () => {
  vi.mocked(getInterfaceLanguages).mockRejectedValue(new ContentReadError('unavailable'));
  const request = previewRequest();
  request.headers.set('accept', 'text/html');
  const response = await proxy(request);
  expect(response.status).toBe(200);
  expectPreviewPrivacy(response);
  expect(response.headers.get('x-middleware-rewrite')).toBeNull();
  expect(response.headers.get('x-middleware-request-x-next-intl-locale')).toBe('fa');
});

test('published model requests without a preview cookie retain their existing HTTP policy', async () => {
  const response = await proxy(new NextRequest('https://oneaster.test/fa/models/example-model'));
  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toBeNull();
  expect(response.headers.get('X-Robots-Tag')).toBeNull();
  expect(response.headers.get('Referrer-Policy')).toBeNull();
  expect(response.headers.get('Vary')).toBeNull();
});

test.each(['/fa/docs', '/fa/models', '/fa/models/example-model/nested', '/models'])(
  'a preview cookie does not mark ordinary or noncanonical pages private: %s',
  async (path) => {
    const response = await proxy(previewRequest(path));
    expect(response.headers.get('Cache-Control')).toBeNull();
    expect(response.headers.get('X-Robots-Tag')).toBeNull();
    expect(response.headers.get('Referrer-Policy')).toBeNull();
    expect(response.headers.get('Vary')).toBeNull();
  },
);

test('unexpected language routing defects are not hidden as CMS outages', async () => {
  const error = new Error('Unexpected application defect');
  vi.mocked(getInterfaceLanguages).mockRejectedValue(error);
  await expect(proxy(new NextRequest('https://oneaster.test/models'))).rejects.toBe(error);
});

test('an unprefixed route still rewrites internally to English during a CMS outage', async () => {
  vi.mocked(getInterfaceLanguages).mockRejectedValue(new ContentReadError('unavailable'));
  const response = await proxy(new NextRequest('https://oneaster.test/models'));
  expect(response.headers.get('location')).toBeNull();
  expect(response.headers.get('x-middleware-rewrite')).toBe('https://oneaster.test/en/models');
});

test('unprefixed English preview detail responses still receive HTTP privacy headers', async () => {
  const response = await proxy(previewRequest('/models/example-model'));
  expect(response.headers.get('x-middleware-rewrite')).toBe(
    'https://oneaster.test/en/models/example-model',
  );
  expectPreviewPrivacy(response);
});
