import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { notFound } from 'next/navigation';
import { AppLocaleProvider } from '../../i18n/app-locale-provider';
import { getPageInterface } from '../../i18n/server';
import { selectClientMessages } from '../../i18n/client-message-scope';
import { Toaster } from '../../components/ui/toast';
import { ThemeProvider } from '../../components/ui/theme-provider';
import { CreationContinuationProvider } from '../../modules/playground/creation-continuation';
import { AuthProvider } from '../../modules/auth/provider';
import { AuthAccountQueryProvider } from '../../modules/auth/account-query-provider';
import { PublicQueryProvider } from '../../lib/query';
import { AccountSessionStorageCleanup } from '../../modules/auth/account-session-storage-cleanup';
import { loginAuthAction, logoutAuthAction } from '../_actions/auth';
import { resolveContentLanguageAction } from '../_actions/content';
import { readAvailableContent } from '../../lib/content/server';
import { readSiteOrigin } from '../../lib/config/site-origin';
import { getPublishedSite } from '../../modules/site/server';
import { SitePublicationProvider } from '../../modules/site';
import { interLatin, interExtended, jetbrainsMono } from '../fonts';
import { Privacy } from './privacy';
import { hasMessageNamespace } from '../../i18n/message-contract';
import '../globals.css';

function rootMetadataBase() {
  try {
    const origin = readSiteOrigin();
    return origin ? new URL(origin) : null;
  } catch {
    return null;
  }
}

export const metadata: Metadata = {
  metadataBase: rootMetadataBase(),
  applicationName: 'OneAster',
  title: { default: 'OneAster', template: '%s — OneAster' },
  formatDetection: { telephone: false },
  icons: {
    icon: [
      { url: '/favicon.svg', type: 'image/svg+xml', sizes: 'any' },
      { url: '/favicon.ico', sizes: '32x32' },
    ],
    apple: { url: '/apple-icon', sizes: '180x180', type: 'image/png' },
  },
};

export default async function LocalizedLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  const interfacePublication = await getPageInterface(locale);
  const publication = interfacePublication.languages;
  const language = publication.locales.find((entry) => entry.code === locale);
  if (!language) notFound();
  const { messages } = interfacePublication;
  const privacyReady =
    hasMessageNamespace(messages, 'consent') &&
    ['cookie', 'privacy'].every((slug) =>
      interfacePublication.legalLinks.some((link) => link.slug === slug),
    );
  const site = await readAvailableContent(getPublishedSite(locale));
  const siteSummary = site
    ? {
        ui: site.ui,
        brand: site.brand,
        apiBaseUrl: site.apiBaseUrl,
        footer: {
          groups: site.footer.groups,
          copyright: site.footer.copyright,
          disclaimer: site.footer.disclaimer,
        },
        header: site.header,
      }
    : null;
  return (
    <html
      lang={language.htmlLang}
      dir={language.direction}
      className={`${interLatin.className} ${interExtended.className} ${jetbrainsMono.className} scroll-pb-[var(--cookie-bar-height,0px)] bg-canvas font-body text-foreground`}
      data-theme="light"
      data-scroll-behavior="smooth"
      suppressHydrationWarning
    >
      <head>
        <link
          rel="alternate"
          type="application/rss+xml"
          title="OneAster Blog RSS"
          href="/blog/rss.xml"
        />
      </head>
      <body suppressHydrationWarning>
        <AppLocaleProvider
          initialLocale={locale}
          initialMessages={selectClientMessages(messages, 'root')}
          publication={publication}
          resolveTarget={resolveContentLanguageAction}
        >
          <ThemeProvider>
            <Toaster>
              <SitePublicationProvider
                site={siteSummary}
                navigationMenus={interfacePublication.navigationMenus}
              >
                <AuthProvider
                  initialSnapshot={{ status: 'restoring' }}
                  actions={{
                    login: loginAuthAction,
                    logout: logoutAuthAction,
                  }}
                >
                  <PublicQueryProvider>
                    <AuthAccountQueryProvider>
                      <CreationContinuationProvider>
                        <AccountSessionStorageCleanup />
                        {privacyReady ? <Privacy>{children}</Privacy> : children}
                      </CreationContinuationProvider>
                    </AuthAccountQueryProvider>
                  </PublicQueryProvider>
                </AuthProvider>
              </SitePublicationProvider>
            </Toaster>
          </ThemeProvider>
        </AppLocaleProvider>
      </body>
    </html>
  );
}
