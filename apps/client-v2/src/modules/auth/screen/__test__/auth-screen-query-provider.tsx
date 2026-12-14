import type { ReactNode } from 'react';
import { vi } from 'vitest';
import { TestLocaleProvider as LocaleProvider } from '../../../../i18n/testing/locale-provider';
import { PublicQueryProvider } from '../../../../lib/query';
import type { AuthResult, AuthSiteStatus } from '../../auth-contract';

export function TestLocaleProvider({ children }: { children: ReactNode }) {
  return (
    <PublicQueryProvider>
      <LocaleProvider>{children}</LocaleProvider>
    </PublicQueryProvider>
  );
}

export function installSiteStatusFetch(read: () => Promise<AuthResult<AuthSiteStatus>>) {
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (path) => {
      if (path !== '/api/auth/site-status') throw new Error('Unexpected public request');
      return Response.json(await read());
    }),
  );
}
