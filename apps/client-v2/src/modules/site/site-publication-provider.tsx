'use client';
import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { NextIntlClientProvider, useMessages, useLocale } from 'next-intl';
import type { PublicSite, PublicNavigationMenu } from './site-contract';

export interface SitePublicationSummary {
  ui: PublicSite['ui'];
  brand: PublicSite['brand'];
  apiBaseUrl: PublicSite['apiBaseUrl'];
  footer: Pick<PublicSite['footer'], 'copyright' | 'disclaimer' | 'groups'>;
  header: PublicSite['header'];
}
const SiteContext = createContext<SitePublicationSummary | null>(null);
export function usePublishedSite() {
  return useContext(SiteContext);
}

const NavigationMenuContext = createContext<PublicNavigationMenu | null>(null);

export function usePublishedNavigationMenu() {
  return useContext(NavigationMenuContext);
}

export function SitePublicationProvider({
  site,
  navigationMenus,
  children,
}: {
  site: SitePublicationSummary | null;
  navigationMenus: { 'site-header': PublicNavigationMenu | null };
  children: ReactNode;
}) {
  const messages = useMessages();
  const locale = useLocale();
  const mergedMessages = useMemo(() => {
    if (!site) return null;
    const labels = {
      ...messages.site,
      ...site.ui,
      brandLine: site.brand.tagline,
      copyright: site.footer.copyright,
      demoLabel: site.footer.disclaimer ?? '',
      siteHeader: {
        console: site.header.consoleLink.label,
        account: site.ui.account,
        register: site.ui.register,
      },
    };
    return { ...messages, site: labels };
  }, [messages, site]);
  const content = (
    <SiteContext value={site}>
      <NavigationMenuContext value={navigationMenus['site-header']}>
        {children}
      </NavigationMenuContext>
    </SiteContext>
  );
  if (!mergedMessages) return content;
  return (
    <NextIntlClientProvider locale={locale} messages={mergedMessages}>
      {content}
    </NextIntlClientProvider>
  );
}
