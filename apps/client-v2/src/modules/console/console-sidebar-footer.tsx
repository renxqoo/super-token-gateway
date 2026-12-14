'use client';

import { CopyButton } from '../../components/ui/copy-button';
import { Terminal } from 'lucide-react';
import { cn } from '../../lib/cn';
import { useTranslations } from '../../lib/i18n';
import { Link } from '../../lib/navigation';
import { Icon } from '../../components/ui/icon';
import { useConsolePageMessages } from './page-messages';

export interface ConsoleSidebarAccount {
  id: string;
  username: string;
  displayName?: string;
}

export function ConsoleSidebarFooter({
  collapsed = false,
  account,
  onNavigate,
}: {
  collapsed?: boolean;
  account?: ConsoleSidebarAccount | null;
  onNavigate?: () => void;
}) {
  const copy = useConsolePageMessages().shell;
  const feedback = useTranslations('cmsModel');
  return (
    <div className="mt-0.5 shrink-0">
      <Link
        href="/cli-mcp"
        onClick={onNavigate}
        title={collapsed ? copy.cliMcp : undefined}
        className={cn(
          'flex min-h-8 items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-[13px] font-medium text-on-surface-variant transition-colors hover:bg-surface-low hover:text-foreground',
          collapsed && 'justify-center px-0',
        )}
      >
        <Terminal className="size-4 shrink-0" aria-hidden="true" />
        <span className={collapsed ? 'sr-only' : 'truncate'}>{copy.cliMcp}</span>
        {!collapsed && (
          <Icon name="arrow-up-right" className="ms-auto text-outline [&_svg]:size-3.5" />
        )}
      </Link>

      {account && !collapsed && (
        <div className="mt-4 flex items-center gap-2 border-t border-border px-2 pt-4">
          <Link
            href="/console/profile"
            className="min-w-0 flex-1 rounded-md hover:text-brand-secondary"
          >
            <div className="truncate text-[13px] font-semibold">
              {account.displayName ?? account.username}
            </div>
            <bdi className="mt-0.5 block truncate font-mono text-xs text-on-surface-variant">
              {account.id}
            </bdi>
          </Link>
          <CopyButton
            value={account.id}
            iconOnly
            label={copy.copyUserId}
            copiedLabel={feedback('copied')}
            failedLabel={feedback('copyFailed')}
            className="shrink-0 text-on-surface-variant hover:bg-surface-low"
          />
        </div>
      )}
    </div>
  );
}
