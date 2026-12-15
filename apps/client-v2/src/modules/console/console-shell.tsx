'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { Dialog } from '@base-ui/react/dialog';
import { cn } from '../../lib/cn';
import { useTranslations } from '../../lib/i18n';
import { ConsoleSidebar } from './console-sidebar';
import type { ConsoleSidebarAccount } from './console-sidebar-footer';
import { ConsoleHeader } from './console-header';
import { ConsoleMobileMenu } from './console-mobile-menu';

export interface ConsoleNavSlotProps {
  collapsed?: boolean;
  mobile?: boolean;
  onNavigate?: () => void;
}

export function ConsoleShell({
  children,
  sidebarHeader,
  renderNav,
  apiOrigin,
  headerWorkspace,
  headerBalance,
  account,
  restoring,
}: {
  children: ReactNode;
  sidebarHeader?: (collapsed: boolean, onNavigate?: () => void) => ReactNode;
  renderNav?: (props: ConsoleNavSlotProps) => ReactNode;
  apiOrigin?: string | null;
  headerWorkspace?: ReactNode;
  headerBalance?: ReactNode;
  account?: ConsoleSidebarAccount | null;
  restoring?: boolean;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const t = useTranslations('console');
  useEffect(() => {
    const desktop = window.matchMedia('(min-width: 768px)');
    const closeOnDesktop = () => {
      if (desktop.matches) setMobileOpen(false);
    };
    desktop.addEventListener('change', closeOnDesktop);
    return () => desktop.removeEventListener('change', closeOnDesktop);
  }, []);
  const closeMobile = () => setMobileOpen(false);
  return (
    <>
      <div
        className={cn(
          'flex min-h-dvh bg-canvas text-foreground [--console-header-height:64px] [--console-content-gutter:--spacing(8)] max-lg:[--console-content-gutter:--spacing(6)] max-md:[--console-content-gutter:--spacing(4)]',
          collapsed
            ? '[--console-sidebar-width:72px]'
            : '[--console-sidebar-width:232px] max-lg:[--console-sidebar-width:200px]',
        )}
      >
        <a
          href="#main"
          className="fixed -top-20 start-5 z-100 rounded-full bg-primary px-5 py-3 text-sm font-semibold text-primary-foreground focus:top-3"
        >
          {t('dashboard')}
        </a>
        <ConsoleSidebar
          collapsed={collapsed}
          header={sidebarHeader?.(collapsed)}
          nav={renderNav?.({ collapsed })}
          account={account}
        />
        <div className="flex min-w-0 flex-1 flex-col">
          <ConsoleHeader
            apiOrigin={apiOrigin}
            restoring={restoring}
            collapsed={collapsed}
            onToggle={() => setCollapsed(!collapsed)}
            onOpenMobile={() => setMobileOpen(true)}
            headerWorkspace={headerWorkspace}
            headerBalance={headerBalance}
          />
          <main
            id="main"
            className="w-full flex-1 px-(--console-content-gutter) pt-6 pb-12 max-md:pt-4"
          >
            {children}
          </main>
        </div>
      </div>
      <Dialog.Root open={mobileOpen} onOpenChange={setMobileOpen}>
        <ConsoleMobileMenu
          onNavigate={closeMobile}
          header={sidebarHeader?.(false, closeMobile)}
          nav={renderNav?.({ mobile: true, onNavigate: closeMobile })}
        />
      </Dialog.Root>
    </>
  );
}
