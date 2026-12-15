import { readPublicApiOrigin } from '../../../modules/console/keys/server';
import { readNextAuthSnapshot } from '../../../modules/auth/server';
import { ConsoleAuthBoundary } from './console-auth-boundary';
import { ConsoleWorkspaceShell } from './console-workspace-shell';
import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { ConsoleAccountProvider } from '../../../modules/console/account';
import { RouteMessages } from '../../../i18n/server';

export const metadata: Metadata = { title: 'Console', robots: { index: false, follow: false } };

export default async function ConsoleLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const snapshot = await readNextAuthSnapshot();
  if (snapshot.status !== 'authenticated')
    return (
      <RouteMessages scope="console" params={params}>
        <ConsoleAuthBoundary shell />
      </RouteMessages>
    );
  return (
    <RouteMessages scope="console" params={params}>
      <ConsoleAccountProvider account={snapshot.session.user}>
        <ConsoleAuthBoundary
          shell
          ownerId={snapshot.session.user.id}
          ownerIssuer={snapshot.session.user.issuer}
        >
          <ConsoleWorkspaceShell apiOrigin={readPublicApiOrigin()}>
            {children}
          </ConsoleWorkspaceShell>
        </ConsoleAuthBoundary>
      </ConsoleAccountProvider>
    </RouteMessages>
  );
}
