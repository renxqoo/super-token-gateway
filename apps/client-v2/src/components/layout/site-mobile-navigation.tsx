import type { ComponentProps } from 'react';
import { Search } from 'lucide-react';
import { useTranslations } from '../../lib/i18n';
import { Dialog } from '../ui/dialog';
import { ThemeToggle } from '../ui/theme-toggle';
import { LanguageSelect } from './language-select';
import { SiteHeaderActions, type SiteHeaderActionsProps } from './site-header-actions';
import { SiteNavigationLinks } from './site-navigation-links';
import { useHeaderLabels } from './site-header-labels';

export function SiteMobileNavigation({
  open,
  onOpenChange,
  onOpenSearch,
  finalFocus,
  ...actions
}: SiteHeaderActionsProps & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOpenSearch: () => void;
  finalFocus: ComponentProps<typeof Dialog>['finalFocus'];
}) {
  const t = useTranslations('site');
  const labels = useHeaderLabels();
  const search = labels('search');
  return (
    <Dialog
      title={t('mobileNavigationLabel')}
      closeLabel={t('closeNavigation')}
      open={open}
      onOpenChange={onOpenChange}
      finalFocus={finalFocus}
      size="compact"
    >
      <nav
        onFocus={(event) =>
          event.target.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
        }
        className="flex flex-col gap-1.5 text-sm"
        id="mobile-menu"
        aria-label={t('mobileNavigationLabel')}
      >
        {search && (
          <button
            type="button"
            onClick={onOpenSearch}
            className="mb-2 flex min-h-11 items-center justify-between gap-3 rounded-xl bg-surface-low px-3.5 text-xs font-medium text-on-surface-variant hover:bg-surface-container hover:text-foreground"
          >
            <span className="flex items-center gap-2">
              <Search className="size-4" aria-hidden="true" />
              <span>{search}</span>
            </span>
            <kbd
              dir="ltr"
              className="font-mono-tabular rounded bg-surface-lowest px-1.5 py-0.5 text-[10px]"
            >
              ⌘K
            </kbd>
          </button>
        )}
        <SiteNavigationLinks layout="menu" onNavigate={actions.onNavigate} />
        <SiteHeaderActions {...actions} layout="menu" />
        <div className="mt-3 flex items-center justify-between border-t border-divider pt-3">
          <ThemeToggle label={labels('theme')} />
          <LanguageSelect compact onNavigate={actions.onNavigate} />
        </div>
      </nav>
    </Dialog>
  );
}
