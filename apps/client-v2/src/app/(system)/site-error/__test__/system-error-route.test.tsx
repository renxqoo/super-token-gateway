import { renderToStaticMarkup } from 'react-dom/server';
import { headers } from 'next/headers';
import { expect, test, vi } from 'vitest';
import SystemErrorLayout from '../layout';
import SystemError from '../page';

vi.mock('next/headers', () => ({ headers: vi.fn() }));
vi.mock('next/font/local', () => ({ default: () => ({ className: 'inter' }) }));

test.each([
  { locale: 'ar', status: '404', lang: 'ar', dir: 'rtl', title: 'الموقع قيد الإنشاء' },
  { locale: 'zh-TW', status: '503', lang: 'zh-TW', dir: 'ltr', title: '網站建設中' },
  {
    locale: 'unknown',
    status: 'unexpected',
    lang: 'en',
    dir: 'ltr',
    title: 'Website under construction',
  },
  { locale: 'fa', status: '503', lang: 'en', dir: 'ltr', title: 'Website under construction' },
])(
  'regression: $locale error copy does not send the home action to an unpublished language',
  async ({ locale, status, lang, dir, title }) => {
    vi.mocked(headers).mockResolvedValue(
      new Headers({
        'x-oneaster-error-locale': locale,
        'x-oneaster-error-status': status,
      }),
    );
    const html = renderToStaticMarkup(await SystemErrorLayout({ children: await SystemError() }));
    expect(html).toContain(`<html lang="${lang}" dir="${dir}"`);
    expect(html).toContain('data-theme="light"');
    expect(html).toContain(title);
    expect(html).toContain('href="/"');
  },
);
