import { cookies, headers } from 'next/headers';
import type { ReactNode } from 'react';
import { googleTagId } from '../../lib/config/google-tag';
import { ConsentProvider } from '../../modules/consent';
import { AnalyticsProvider } from '../../modules/analytics';
import { PREVIEW_COOKIE } from '../../modules/model-content';

export async function Privacy({ children }: { children: ReactNode }) {
  const [requestHeaders, jar] = await Promise.all([headers(), cookies()]);
  const optOut = requestHeaders.get('Sec-GPC') === '1';
  const preview = jar.has(PREVIEW_COOKIE);
  return (
    <ConsentProvider key={String(optOut)} serverOptOut={optOut}>
      <AnalyticsProvider containerId={preview ? null : googleTagId(process.env)}>
        {children}
      </AnalyticsProvider>
    </ConsentProvider>
  );
}
