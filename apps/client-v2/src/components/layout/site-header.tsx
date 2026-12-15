'use client';

import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { OverlayContainer } from '../ui/overlay-container';
import { MainNavigation } from './main-navigation';
import { GlobalCommandPalette, useCommandPaletteShortcut } from './global-command-palette';
import { Wordmark } from './wordmark';
import { SiteHeaderTools } from './site-header-tools';
import type { SiteHeaderActionsProps } from './site-header-actions';
import { SiteMobileNavigation } from './site-mobile-navigation';

interface SiteHeaderProps extends Pick<
  SiteHeaderActionsProps,
  'authenticated' | 'consoleHref' | 'onNavigate'
> {
  homeLinkRef?: RefObject<HTMLAnchorElement | null>;
}

type HeaderPanel = 'navigation' | 'models' | 'search' | null;

export function SiteHeader({
  authenticated,
  consoleHref,
  homeLinkRef,
  onNavigate,
}: SiteHeaderProps) {
  const [panel, setPanel] = useState<HeaderPanel>(null);
  const header = useRef<HTMLElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const localHomeLink = useRef<HTMLAnchorElement>(null);
  const homeLink = homeLinkRef ?? localHomeLink;
  const overlay = useRef<HTMLDivElement>(null);
  const changeSearch = useCallback((open: boolean) => setPanel(open ? 'search' : null), []);
  useCommandPaletteShortcut(panel === 'search', changeSearch);

  useEffect(() => {
    const desktop = window.matchMedia('(min-width: 64rem)');
    function handleBreakpoint() {
      if (document.activeElement === menuButton.current) homeLink.current?.focus();
      menuButton.current = null;
      setPanel((active) => (active === 'search' ? active : null));
    }
    desktop.addEventListener('change', handleBreakpoint);
    return () => desktop.removeEventListener('change', handleBreakpoint);
  }, [homeLink]);

  function openNavigation(trigger: HTMLButtonElement) {
    menuButton.current = trigger;
    setPanel('navigation');
  }

  function navigate() {
    setPanel(null);
    onNavigate?.();
  }

  return (
    <>
      <header
        ref={header}
        id="site-header"
        className="site-header sticky top-0 z-50 h-16 w-full shrink-0 bg-header-background shadow-[inset_0_-1px_0_var(--divider)]"
      >
        <div className="mx-auto flex h-full max-w-[1536px] items-center gap-4 px-4 sm:px-6 lg:gap-5 lg:px-8 xl:gap-8 xl:px-12 2xl:gap-12">
          <Wordmark
            ref={homeLink}
            size="lg"
            onNavigate={navigate}
            className="h-11 gap-2 text-foreground transition-transform active:scale-[0.98]"
          />
          <MainNavigation
            onNavigate={onNavigate}
            anchor={header}
            modelsOpen={panel === 'models'}
            onModelsChange={(open) => setPanel(open ? 'models' : null)}
            menuOpen={panel === 'navigation'}
            onOpenMenu={openNavigation}
          />
          <SiteHeaderTools
            onNavigate={onNavigate}
            authenticated={authenticated}
            consoleHref={consoleHref}
            menuOpen={panel === 'navigation'}
            onOpenMenu={openNavigation}
            onOpenSearch={() => changeSearch(true)}
          />
        </div>
      </header>

      {panel === 'search' && (
        <GlobalCommandPalette open onOpenChange={changeSearch} onNavigate={onNavigate} />
      )}

      <div ref={overlay}>
        <OverlayContainer value={overlay}>
          <SiteMobileNavigation
            open={panel === 'navigation'}
            onOpenChange={(open) => setPanel(open ? 'navigation' : null)}
            onOpenSearch={() => changeSearch(true)}
            finalFocus={() =>
              menuButton.current?.isConnected ? menuButton.current : (homeLink.current ?? false)
            }
            authenticated={authenticated}
            consoleHref={consoleHref}
            onNavigate={navigate}
          />
        </OverlayContainer>
      </div>
    </>
  );
}
