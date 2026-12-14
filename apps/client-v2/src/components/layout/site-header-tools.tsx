import { Menu, Search } from 'lucide-react';
import { useTranslations } from '../../lib/i18n';
import { Button } from '../ui/button';
import { ThemeToggle } from '../ui/theme-toggle';
import { LanguageSelect } from './language-select';
import { SiteHeaderActions, type SiteHeaderActionsProps } from './site-header-actions';
import { useHeaderLabels } from './site-header-labels';

export function SiteHeaderTools({
  authenticated,
  consoleHref,
  menuOpen,
  onOpenMenu,
  onOpenSearch,
  onNavigate,
}: Pick<SiteHeaderActionsProps, 'authenticated' | 'consoleHref' | 'onNavigate'> & {
  menuOpen: boolean;
  onOpenMenu: (trigger: HTMLButtonElement) => void;
  onOpenSearch: () => void;
}) {
  const t = useTranslations('site');
  const labels = useHeaderLabels();
  const search = labels('search');
  return (
    <div className="ms-auto flex shrink-0 items-center gap-1 xl:gap-2">
      {search && (
        <Button
          variant="ghost"
          size="icon"
          className="rounded-none hover:bg-foreground/5 lg:size-9 lg:min-h-9 xl:w-auto xl:px-2.5 xl:font-medium"
          onClick={onOpenSearch}
          aria-label={search}
          aria-keyshortcuts="Control+k Meta+k"
          aria-haspopup="dialog"
        >
          <Search aria-hidden="true" />
          <span className="hidden xl:inline">{search}</span>
          <kbd
            dir="ltr"
            className="hidden border border-foreground/10 px-1 font-mono-tabular text-[11px] leading-4 xl:inline"
          >
            ⌘K
          </kbd>
        </Button>
      )}
      <div className="hidden items-center gap-1 lg:flex xl:gap-2">
        <ThemeToggle variant="plain" className="rounded-none" label={labels('theme')} />
        <LanguageSelect
          compact
          onNavigate={onNavigate}
          appearance="tonal"
          className="h-9 rounded-none bg-transparent text-muted-foreground hover:bg-foreground/5"
        />
        <span aria-hidden="true" className="mx-1.5 h-4 w-px bg-foreground/15" />
        <SiteHeaderActions
          onNavigate={onNavigate}
          authenticated={authenticated}
          consoleHref={consoleHref}
        />
      </div>
      <Button
        variant="ghost"
        size="icon"
        className="rounded-none text-foreground hover:bg-foreground/5 lg:hidden"
        id="menu-toggle"
        aria-label={t('openNavigation')}
        aria-expanded={menuOpen}
        aria-haspopup="dialog"
        aria-controls="mobile-menu"
        onClick={(event) => onOpenMenu(event.currentTarget)}
      >
        <Menu aria-hidden="true" />
      </Button>
    </div>
  );
}
