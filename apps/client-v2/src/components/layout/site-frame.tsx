'use client';

import { usePathname } from '../../lib/navigation';
import { useRef, type ReactNode, type RefObject } from 'react';
import { SiteHeader } from './site-header';
import { SiteFooter } from './site-footer';
import { useTranslations } from '../../lib/i18n';
import { getConsoleEntryHref, getConsoleHref } from '../../modules/console/routes';
import { useAuth } from '../../modules/auth/session';
import { ConsoleEntryContext } from '../../modules/site';
import { BackToTop } from '../ui/back-to-top';
import type { SitePage } from './site-page';

interface SiteFrameProps {
  children: ReactNode;
  standalone?: boolean;
  onNavigate?: () => void;
  modelDirectory?: ReactNode;
  legalLinks?: ReactNode;
  socialLinks?: ReactNode;
}

export function SiteFrame({ children, standalone, onNavigate, ...footer }: SiteFrameProps) {
  const t = useTranslations('site');
  const homeLinkRef = useRef<HTMLAnchorElement>(null);
  const auth = useAuth();
  const content = (
    <>
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:start-4 focus:top-4 focus:z-[60] focus:rounded-full focus:bg-primary focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-primary-foreground focus:ring-2 focus:ring-ring"
      >
        {t('skip')}
      </a>
      <SiteHeader
        authenticated={auth.isLogin}
        consoleHref={getConsoleEntryHref(getConsoleHref(), !auth.isLogin)}
        homeLinkRef={homeLinkRef}
        onNavigate={onNavigate}
      />
      {children}
    </>
  );
  return (
    <ConsoleEntryContext value={!auth.isLogin}>
      {standalone ? (
        content
      ) : (
        <PublicContent homeLinkRef={homeLinkRef} {...footer}>
          {content}
        </PublicContent>
      )}
    </ConsoleEntryContext>
  );
}

function PublicContent({
  children,
  homeLinkRef,
  ...footer
}: Omit<SiteFrameProps, 'standalone' | 'onNavigate'> & {
  homeLinkRef: RefObject<HTMLAnchorElement | null>;
}) {
  const t = useTranslations('site');
  const pathname = usePathname();
  const current = currentSection(pathname);
  return (
    <div
      className={`group/site relative min-h-screen bg-canvas font-body text-foreground [&>#site-header]:-mb-16 ${current}-page ${current === 'create' ? '[&_main_.rounded-full]:rounded-[9999px]' : ''}`}
    >
      {children}
      <SiteFooter {...footer} topDivider={pathname !== '/'} />
      <BackToTop
        className="bottom-[max(6rem,env(safe-area-inset-bottom),calc(var(--cookie-bar-height,0px)+1rem))] max-xl:group-has-[[data-model-workspace=studio]]/site:hidden"
        label={t('backToTop')}
        focusTarget={homeLinkRef}
      />
    </div>
  );
}

function currentSection(pathname: string): SitePage {
  if (pathname.startsWith('/legal/')) return 'legal';
  if (pathname.startsWith('/models')) return 'models';
  if (pathname.startsWith('/blog')) return 'blog';
  if (pathname === '/creative-hub' || pathname.startsWith('/create')) return 'create';
  if (pathname.startsWith('/pricing')) return 'pricing';
  if (pathname.startsWith('/cli-mcp')) return 'cli-mcp';
  if (pathname.startsWith('/coding-agents')) return 'coding-agents';
  if (pathname.startsWith('/about')) return 'about';
  return 'home';
}
