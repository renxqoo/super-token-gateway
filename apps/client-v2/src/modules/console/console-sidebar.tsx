import type { ReactNode } from 'react';
import { Wordmark } from '../../components/layout/wordmark';
import { cn } from '../../lib/cn';
import { useTranslations } from '../../lib/i18n';
import { ConsoleMenu } from './console-menu';
import { ConsoleSidebarFooter, type ConsoleSidebarAccount } from './console-sidebar-footer';

export function ConsoleSidebar({
  collapsed,
  header,
  nav,
  account,
}: {
  collapsed: boolean;
  header?: ReactNode;
  nav?: ReactNode;
  account?: ConsoleSidebarAccount | null;
}) {
  const t = useTranslations('console');
  return (
    <aside
      className="z-20 border-e border-border w-(--console-sidebar-width) shrink-0 self-stretch bg-sidebar text-sidebar-foreground max-md:hidden motion-safe:transition-[width] motion-safe:duration-200"
      data-collapsed={collapsed}
      id="console-sidebar"
    >
      <div className="sticky top-0 flex h-dvh flex-col justify-between overflow-y-auto px-3 py-4">
        <div className="flex flex-auto flex-col">
          <div
            className={cn(
              'mb-4 flex min-h-8 items-center',
              collapsed ? 'justify-center px-0' : 'justify-between px-2',
            )}
          >
            <Wordmark size="lg" className={collapsed ? '[&>span:last-child]:hidden' : undefined} />
            {!collapsed && (
              <span className="rounded-md border border-border px-1.5 py-0.5 text-[11px] font-medium text-on-surface-variant max-lg:hidden">
                {t('console')}
              </span>
            )}
          </div>
          {header && <div className="mb-4">{header}</div>}
          {nav ?? <ConsoleMenu collapsed={collapsed} />}
        </div>
        <ConsoleSidebarFooter collapsed={collapsed} account={account} />
      </div>
    </aside>
  );
}
