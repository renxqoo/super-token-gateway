import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { RouteMessages } from '../../../i18n/server';
import { PublishedAnnouncements } from '../published-announcements';

export const metadata: Metadata = { robots: { index: false, follow: false } };

export default function AuthenticationLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ locale: string }>;
}) {
  return (
    <div className="flex min-h-svh flex-col bg-card">
      <PublishedAnnouncements />
      <div className="flex min-h-0 flex-1 flex-col">
        <RouteMessages scope="auth" params={params}>
          {children}
        </RouteMessages>
      </div>
    </div>
  );
}
