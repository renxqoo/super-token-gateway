'use client';

import { useState, type ReactNode } from 'react';
import { Link } from '../../lib/navigation';
import { Search } from 'lucide-react';
import { Button } from '../../components/ui/button';
import { Icon } from '../../components/ui/icon';
import { ThemeToggle } from '../../components/ui/theme-toggle';
import {
  GlobalCommandPalette,
  useCommandPaletteShortcut,
} from '../../components/layout/global-command-palette';
import { LanguageSelect } from '../../components/layout/language-select';
import { Wordmark } from '../../components/layout/wordmark';
import { useTranslations } from '../../lib/i18n';
import { AuthAccountMenu } from '../auth/auth-account-menu';
import { useConsolePageMessages } from './page-messages';
import { getConsoleHref } from './routes';

export function ConsoleHeader({
  collapsed,
  onToggle,
  onOpenMobile,
  apiOrigin,
  restoring = false,
  headerWorkspace,
  headerBalance,
}: {
  collapsed: boolean;
  onToggle: () => void;
  onOpenMobile?: () => void;
  apiOrigin?: string | null;
  restoring?: boolean;
  headerWorkspace?: ReactNode;
  headerBalance?: ReactNode;
}) {
  const t = useTranslations('console');
  const copy = useConsolePageMessages().shell;
  const [searchOpen, setSearchOpen] = useState(false);
  useCommandPaletteShortcut(searchOpen, setSearchOpen, !restoring);
  const accountLabel = t('account');
  return (
    <>
      <header className="sticky top-0 z-30 flex h-[var(--console-header-height)] shrink-0 items-center border-b border-border bg-card/95 backdrop-blur-md">
        <div className="flex h-full w-full items-center justify-between gap-3 px-(--console-content-gutter)">
          <div className="flex min-w-0 items-center gap-2">
            <Button
              variant="ghost"
              size="icon"
              className="size-9 min-h-9 shrink-0 rounded-lg md:hidden"
              disabled={restoring}
              onClick={onOpenMobile}
              aria-label={t('openMenu')}
            >
              <Icon name="panel-left" className="rtl:rotate-180" />
            </Button>
            <div className="md:hidden">
              <Wordmark className="max-[460px]:[&>span:last-child]:hidden" />
            </div>
            <Button
              variant="ghost"
              size="icon"
              className="size-9 min-h-9 shrink-0 rounded-lg text-on-surface-variant hover:bg-surface-low hover:text-foreground max-md:hidden"
              disabled={restoring}
              onClick={onToggle}
              aria-label={t(collapsed ? 'expand' : 'collapse')}
              aria-expanded={!collapsed}
              aria-controls="console-sidebar"
            >
              <Icon name="panel-left" className="rtl:rotate-180 [&_svg]:size-4" />
            </Button>
            <div className="min-w-0 overflow-hidden max-md:hidden">
              {headerWorkspace ?? (
                <span className="text-[13.5px] font-medium text-on-surface-variant">
                  {t('console')}
                </span>
              )}
            </div>
          </div>
          <div className="ms-auto flex shrink-0 items-center gap-2 max-lg:gap-0.5">
            <button
              type="button"
              disabled={restoring}
              onClick={() => setSearchOpen(true)}
              aria-label={copy.searchTrigger}
              className="inline-flex size-9 items-center justify-center gap-2 rounded-lg text-[13px] text-on-surface-variant transition-colors hover:bg-surface-low hover:text-foreground xl:w-auto xl:border xl:border-border xl:bg-canvas xl:px-3"
            >
              <Search className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="hidden max-w-48 truncate whitespace-nowrap xl:block">
                {copy.searchTrigger}
              </span>
              <kbd className="ms-1 hidden rounded border border-border bg-card px-1.5 py-0.5 text-[11px] font-medium xl:inline-block">
                ⌘K
              </kbd>
            </button>
            {headerBalance ?? (
              <Link
                href={getConsoleHref('billing')}
                className="hidden h-9 items-center rounded-full bg-inverse-surface px-3.5 text-xs font-semibold text-surface-lowest shadow-[0_2px_10px_rgba(15,23,42,0.04)] transition-opacity hover:opacity-90 sm:inline-flex"
              >
                + {t('billing')}
              </Link>
            )}
            <ThemeToggle variant="console" className="size-9 hover:bg-surface-low" />
            <LanguageSelect
              compact
              appearance="tonal"
              className="h-9 bg-card px-2 text-xs hover:bg-surface-low"
            />
            <AuthAccountMenu
              label={accountLabel}
              profileLink={{ href: getConsoleHref('profile'), label: t('profile.title') }}
              className="grid size-9 place-items-center rounded-full bg-brand-secondary/10 text-xs font-semibold text-brand-secondary transition-colors hover:bg-brand-secondary/20"
            />
          </div>
        </div>
      </header>
      {searchOpen && (
        <GlobalCommandPalette
          apiOrigin={apiOrigin}
          open={searchOpen}
          onOpenChange={setSearchOpen}
        />
      )}
    </>
  );
}
