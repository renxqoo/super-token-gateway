import { ArrowUpRight } from 'lucide-react';
import { cn } from '../../lib/cn';
import { useTranslations } from '../../lib/i18n';
import { Link } from '../../lib/navigation';

export interface SiteHeaderActionsProps {
  authenticated: boolean;
  consoleHref: string;
  onNavigate?: () => void;
  layout?: 'inline' | 'menu';
}

export function SiteHeaderActions({
  authenticated,
  consoleHref,
  onNavigate,
  layout = 'inline',
}: SiteHeaderActionsProps) {
  const t = useTranslations('site.siteHeader');
  const menu = layout === 'menu';
  return (
    <div
      className={
        menu
          ? 'mt-2 flex flex-col gap-2 border-t border-divider pt-3'
          : 'flex items-center gap-2 text-sm'
      }
    >
      {!authenticated && (
        <Link
          href={consoleHref}
          prefetch={false}
          onClick={onNavigate}
          className={cn(
            'inline-flex items-center font-medium text-foreground',
            menu
              ? 'min-h-11 justify-between rounded-xl bg-surface-low px-4 hover:bg-surface-container'
              : 'h-9 px-3 whitespace-nowrap hover:bg-foreground/5',
          )}
        >
          <span className={menu ? 'wrap-anywhere' : 'max-w-36 truncate'}>{t('console')}</span>
          {menu && <ArrowUpRight aria-hidden="true" className="size-4 shrink-0" />}
        </Link>
      )}
      <Link
        href={authenticated ? consoleHref : '/register'}
        prefetch={false}
        onClick={onNavigate}
        className={cn(
          'inline-flex items-center justify-center gap-1.5 bg-primary px-4 font-semibold text-primary-foreground hover:bg-primary-hover active:scale-[0.98]',
          menu ? 'min-h-11 rounded-full' : 'h-9 px-5 whitespace-nowrap',
        )}
      >
        <span className={menu ? 'wrap-anywhere' : 'max-w-36 truncate'}>
          {authenticated ? t('console') : t('register')}
        </span>
        {(authenticated || menu) && (
          <ArrowUpRight aria-hidden="true" className="size-3.5 shrink-0" />
        )}
      </Link>
    </div>
  );
}
