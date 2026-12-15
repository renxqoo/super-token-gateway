import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { headers } from 'next/headers';
import { getSystemErrorLocale } from '../../../i18n/system-error-messages';
import { interLatin, interExtended } from '../../fonts';
import '../../globals.css';

export const metadata: Metadata = {
  title: 'OneAster',
  robots: { index: false, follow: false },
  icons: { icon: { url: '/favicon.svg', type: 'image/svg+xml', sizes: 'any' } },
};

export default async function SystemErrorLayout({ children }: { children: ReactNode }) {
  const requestHeaders = await headers();
  const locale = getSystemErrorLocale(requestHeaders.get('x-oneaster-error-locale'));
  return (
    <html
      lang={locale}
      dir={locale === 'ar' ? 'rtl' : 'ltr'}
      className={`${interLatin.className} ${interExtended.className} bg-background font-body text-foreground`}
      data-theme="light"
    >
      <body>{children}</body>
    </html>
  );
}
