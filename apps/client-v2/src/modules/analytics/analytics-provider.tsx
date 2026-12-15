'use client';

import Script from 'next/script';
import { createContext, useContext, useLayoutEffect, useState, type ReactNode } from 'react';
import { useLocale } from '../../lib/i18n';
import { usePathname } from '../../lib/navigation';
import { useConsent } from '../consent';
import { createAnalytics, publicPage, type AnalyticsAdapter } from './events';
import { createGoogleTagManager } from './google-tag-manager';

const Context = createContext(createAnalytics([], () => false));

export function useAnalytics() {
  return useContext(Context);
}

function createPageTracker(adapters: readonly AnalyticsAdapter[], allowed: () => boolean) {
  let lastPage: string | null = null;
  const analytics = createAnalytics(adapters, () => lastPage !== null && allowed());

  function visit(key: string, page: ReturnType<typeof publicPage>) {
    if (!page || !allowed()) {
      lastPage = null;
      return;
    }
    if (lastPage === key) return;
    lastPage = key;
    analytics.track('oneaster_page_view', { page });
  }

  return { analytics, visit };
}

export function AnalyticsProvider({
  children,
  containerId,
}: {
  children: ReactNode;
  containerId: string | null;
}) {
  const { state, read } = useConsent();
  const pathname = usePathname();
  const locale = useLocale();
  const page = publicPage(pathname);
  const pathKey = `${locale}:${pathname}`;
  const allowAnalytics = typeof state === 'object' && state.analytics;
  const active = allowAnalytics && state.marketing;
  const enabled = active && page !== null && !!containerId;
  const [google] = useState(() =>
    createGoogleTagManager(() => {
      const choice = read();
      return typeof choice === 'object' && choice.marketing;
    }),
  );
  const [tracker] = useState(() =>
    createPageTracker([google], () => {
      const choice = read();
      return typeof choice === 'object' && choice.analytics;
    }),
  );
  useLayoutEffect(() => {
    if (enabled) google.start();
    else google.stop(!active);
    tracker.visit(pathKey, allowAnalytics ? page : null);
  }, [enabled, active, allowAnalytics, page, pathKey, tracker, google]);

  return (
    <Context value={tracker.analytics}>
      {children}
      {enabled && (
        <Script
          id="oneaster-gtm"
          strategy="afterInteractive"
          src={`https://www.googletagmanager.com/gtm.js?id=${containerId}`}
          onError={google.failed}
          referrerPolicy="origin"
        />
      )}
    </Context>
  );
}
