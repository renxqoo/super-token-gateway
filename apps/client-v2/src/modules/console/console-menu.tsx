'use client';

import {
  BarChart3,
  Bell,
  Headset,
  KeyRound,
  LayoutGrid,
  SlidersHorizontal,
  Users,
  Wallet,
} from 'lucide-react';
import { Link, usePathname } from '../../lib/navigation';
import { Icon } from '../../components/ui/icon';
import { cn } from '../../lib/cn';
import { useLocale, useTranslations } from '../../lib/i18n';
import { getDocumentationHref } from '../../lib/documentation';
import { consoleNavigationGroups } from './console-navigation';
import { useConsolePageMessages } from './page-messages';
import { getConsoleHref, parseConsoleWorkspace, personalConsoleDashboardHref } from './routes';

function NavIcon({ name, active }: { name: string; active: boolean }) {
  const tone = active ? 'text-brand-secondary' : 'text-on-surface-variant';
  if (name === 'layout-dashboard')
    return <LayoutGrid className={cn('size-[18px] shrink-0', tone)} aria-hidden="true" />;
  if (name === 'chart')
    return <BarChart3 className={cn('size-[18px] shrink-0', tone)} aria-hidden="true" />;
  if (name === 'key')
    return <KeyRound className={cn('size-[18px] shrink-0', tone)} aria-hidden="true" />;
  if (name === 'wallet')
    return <Wallet className={cn('size-[18px] shrink-0', tone)} aria-hidden="true" />;
  if (name === 'bell')
    return <Bell className={cn('size-[18px] shrink-0', tone)} aria-hidden="true" />;
  if (name === 'sliders')
    return <SlidersHorizontal className={cn('size-[18px] shrink-0', tone)} aria-hidden="true" />;
  if (name === 'layers')
    return <Users className={cn('size-[18px] shrink-0', tone)} aria-hidden="true" />;
  if (name === 'mail')
    return <Headset className={cn('size-[18px] shrink-0', tone)} aria-hidden="true" />;
  return <Icon name={name} className={cn(tone, '[&_svg]:size-[18px]')} />;
}

export function ConsoleNavLink({
  href,
  icon,
  label,
  active,
  collapsed = false,
  badge,
}: {
  href: string;
  icon: string;
  label: string;
  active: boolean;
  collapsed?: boolean;
  badge?: string | number;
}) {
  return (
    <Link
      href={href}
      title={collapsed ? label : undefined}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'relative flex min-h-10 items-center gap-3 rounded-lg px-3 py-2 text-sm transition-colors focus-visible:bg-sidebar-accent',
        active
          ? 'bg-brand-secondary/10 font-semibold text-brand-secondary'
          : 'font-medium text-on-surface-variant hover:bg-surface-low/80 hover:text-foreground',
        collapsed && 'justify-center px-0',
      )}
    >
      <NavIcon name={icon} active={active} />
      <span className={collapsed ? 'sr-only' : 'truncate'}>{label}</span>
      {!collapsed && badge !== undefined && (
        <span className="font-mono-tabular ms-auto rounded-full bg-secondary-container px-2 py-0.5 text-[11px] leading-none font-semibold text-on-secondary-container">
          {badge}
        </span>
      )}
      {active && !collapsed && badge === undefined && (
        <span
          className="ms-auto size-1.5 shrink-0 rounded-full bg-brand-secondary"
          aria-hidden="true"
        />
      )}
    </Link>
  );
}

export function ConsoleDiscoverLinks({
  collapsed = false,
  mobile = false,
}: {
  collapsed?: boolean;
  mobile?: boolean;
}) {
  const t = useTranslations('console');
  const locale = useLocale();
  return (
    <div className="mt-auto flex flex-col gap-0.5 pt-6">
      <span
        className={cn(
          'mb-1.5 px-3 text-[11px] font-medium tracking-wide text-on-surface-variant',
          collapsed && 'sr-only',
        )}
      >
        {t('discoverGroup')}
      </span>
      <Link
        href="/models"
        title={collapsed ? t('models') : undefined}
        className={cn(
          'flex min-h-9 items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-[13px] font-medium text-on-surface-variant transition-colors hover:bg-surface-low hover:text-foreground focus-visible:bg-surface-low focus-visible:text-foreground',
          collapsed && 'justify-center px-0',
        )}
      >
        <Icon name="cube" className="shrink-0 [&_svg]:size-4" />
        <span className={collapsed ? 'sr-only' : 'truncate'}>{t('models')}</span>
        {!collapsed && (
          <Icon name="arrow-up-right" className="ms-auto text-outline [&_svg]:size-3.5" />
        )}
      </Link>
      <a
        href={getDocumentationHref(locale)}
        target={mobile ? undefined : '_blank'}
        rel="noopener noreferrer"
        title={collapsed ? t('docs') : undefined}
        className={cn(
          'flex min-h-9 items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-[13px] font-medium text-on-surface-variant transition-colors hover:bg-surface-low hover:text-foreground focus-visible:bg-surface-low focus-visible:text-foreground',
          collapsed && 'justify-center px-0',
        )}
      >
        <Icon name="book-open" className="shrink-0 [&_svg]:size-4" />
        <span className={collapsed ? 'sr-only' : 'truncate'}>{t('docs')}</span>
        {!collapsed && (
          <Icon name="arrow-up-right" className="ms-auto text-outline [&_svg]:size-3.5" />
        )}
      </a>
    </div>
  );
}

export function ConsoleMenu({
  collapsed = false,
  mobile = false,
  onNavigate,
  supportBadge,
}: {
  collapsed?: boolean;
  mobile?: boolean;
  onNavigate?: () => void;
  supportBadge?: number;
}) {
  const t = useTranslations('console');
  const messages = useTranslations();
  const copy = useConsolePageMessages().shell;
  const workspace = parseConsoleWorkspace(usePathname());
  return (
    <nav
      aria-label={t(mobile ? 'mobileNavigation' : 'navigation')}
      className={cn('flex flex-1 flex-col gap-0.5', mobile && 'px-3 [&_a]:min-h-11')}
      onClick={onNavigate}
    >
      {consoleNavigationGroups.map(({ groupKey, items }, groupIndex) => (
        <div key={groupKey} className="flex flex-col gap-0.5">
          <span
            className={cn(
              groupIndex === 0 ? 'mt-1 mb-1.5' : 'mt-4 mb-1',
              'px-3 text-[11px] font-medium tracking-wide text-on-surface-variant',
              collapsed && 'sr-only',
            )}
          >
            {t(groupKey)}
          </span>
          {items.map(({ section, icon }) => {
            const href = getConsoleHref(section);
            let label: string;
            if (section === 'support') label = messages('support.title');
            else if (section === 'teams') label = copy.navTeamWorkspaces;
            else if (section === 'billing') label = copy.navBilling;
            else if (section === 'alerts') label = 'Alerts';
            else if (section === 'preferences') label = 'Routing';
            else label = t(section);
            const active = workspace.kind === 'personal' && workspace.section === section;
            return (
              <ConsoleNavLink
                key={href}
                href={section === 'dashboard' ? personalConsoleDashboardHref : href}
                icon={icon}
                label={label}
                active={active}
                collapsed={collapsed}
                badge={section === 'support' && supportBadge ? supportBadge : undefined}
              />
            );
          })}
        </div>
      ))}
      <ConsoleDiscoverLinks collapsed={collapsed} mobile={mobile} />
    </nav>
  );
}
