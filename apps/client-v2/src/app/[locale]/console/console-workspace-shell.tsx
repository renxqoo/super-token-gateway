'use client';

import type { ReactNode } from 'react';
import {
  InvoiceTicketProvider,
  ConsoleShell,
  type ConsoleNavSlotProps,
} from '../../../modules/console';
import { useOptionalConsoleAccount } from '../../../modules/console/account';
import { HeaderWalletPill } from '../../../modules/console/billing';
import {
  ConsoleWorkspaceBreadcrumb,
  ConsoleWorkspaceNav,
  WorkspaceSwitcher,
} from '../../../modules/console/teams/shell';

function renderSidebarHeader(collapsed: boolean, onNavigate?: () => void) {
  return <WorkspaceSwitcher collapsed={collapsed} onNavigate={onNavigate} />;
}

function renderWorkspaceNav(props: ConsoleNavSlotProps) {
  return <ConsoleWorkspaceNav {...props} />;
}

export function ConsoleWorkspaceShell({
  children,
  apiOrigin,
}: {
  children: ReactNode;
  apiOrigin: string | null;
}) {
  const account = useOptionalConsoleAccount();
  return (
    <ConsoleShell
      apiOrigin={apiOrigin}
      sidebarHeader={renderSidebarHeader}
      renderNav={renderWorkspaceNav}
      headerWorkspace={<ConsoleWorkspaceBreadcrumb />}
      headerBalance={<HeaderWalletPill />}
      account={account}
    >
      <InvoiceTicketProvider key={JSON.stringify([account?.issuer, account?.id])}>
        {children}
      </InvoiceTicketProvider>
    </ConsoleShell>
  );
}
