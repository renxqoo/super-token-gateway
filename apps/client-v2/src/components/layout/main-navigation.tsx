'use client';

import { Popover } from '@base-ui/react/popover';
import { Ellipsis } from 'lucide-react';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { useTranslations } from '../../lib/i18n';
import { usePublishedNavigationMenu } from '../../modules/site';
import { Button } from '../ui/button';
import { ModelsMegaMenu } from './models-mega-menu';
import { SiteNavigationLinks } from './site-navigation-links';

function useNavigationOverflow() {
  const menu = usePublishedNavigationMenu();
  const container = useRef<HTMLDivElement>(null);
  const links = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState(false);

  useEffect(() => {
    const frame = container.current;
    const row = links.current;
    if (!menu?.items.length || !frame || !row) return () => {};
    const measure = () => {
      setOverflow(
        row.offsetWidth > frame.clientWidth ||
          Array.from(row.querySelectorAll('a')).some((link) => link.scrollWidth > link.clientWidth),
      );
    };
    const observer = new ResizeObserver(measure);
    observer.observe(frame);
    observer.observe(row);
    measure();
    return () => observer.disconnect();
  }, [menu]);

  return { container, links, overflow, empty: !menu?.items.length };
}

export function MainNavigation({
  anchor,
  onNavigate,
  modelsOpen,
  onModelsChange,
  menuOpen,
  onOpenMenu,
}: {
  onNavigate?: () => void;
  anchor: RefObject<HTMLElement | null>;
  modelsOpen: boolean;
  onModelsChange: (open: boolean) => void;
  menuOpen: boolean;
  onOpenMenu: (trigger: HTMLButtonElement) => void;
}) {
  const t = useTranslations('site');
  const modelsMenu = useRef<Popover.Root.Actions>(null);
  const { container, links, overflow, empty } = useNavigationOverflow();
  if (empty) return <nav className="hidden" aria-label={t('mainNavigationLabel')} />;

  return (
    <Popover.Root
      actionsRef={modelsMenu}
      open={modelsOpen}
      onOpenChange={onModelsChange}
      modal="trap-focus"
    >
      <nav aria-label={t('mainNavigationLabel')} className="hidden min-w-0 lg:flex">
        <div ref={container} className="flex min-w-0 items-center">
          <div className="min-w-0 overflow-x-auto overscroll-x-contain [scrollbar-width:none]">
            <div
              ref={links}
              className="flex w-max items-center gap-1 xl:gap-2 2xl:gap-4"
              onFocus={(event) => {
                if (overflow)
                  event.target.scrollIntoView({
                    block: 'nearest',
                    inline: 'nearest',
                    behavior: 'instant',
                  });
              }}
            >
              <SiteNavigationLinks
                layout="inline"
                modelsOpen={modelsOpen}
                onNavigate={() => {
                  modelsMenu.current?.close();
                  onNavigate?.();
                }}
              />
            </div>
          </div>
          {overflow && (
            <Button
              variant="ghost"
              size="icon"
              className="ms-1 size-9 min-h-9 rounded-none text-foreground hover:bg-foreground/5"
              aria-label={t('openNavigation')}
              aria-expanded={menuOpen}
              aria-haspopup="dialog"
              aria-controls="mobile-menu"
              onClick={(event) => onOpenMenu(event.currentTarget)}
            >
              <Ellipsis aria-hidden="true" />
            </Button>
          )}
        </div>
      </nav>
      <ModelsMegaMenu
        anchor={anchor}
        onClose={() => {
          onModelsChange(false);
          onNavigate?.();
        }}
      />
    </Popover.Root>
  );
}
