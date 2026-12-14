'use client';

import { Cookie, X } from 'lucide-react';
import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Link } from '../../lib/navigation';
import { useTranslations } from '../../lib/i18n';
import { Button } from '../../components/ui/button';
import { useConsent } from './consent-provider';

const OpenSettings = createContext<((trigger: HTMLButtonElement) => void) | null>(null);

export function CookieSettings() {
  const open = useContext(OpenSettings);
  const t = useTranslations('consent');
  if (!open) return null;
  return (
    <button
      type="button"
      className="block cursor-pointer rounded-sm text-start transition-colors hover:text-white focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
      onClick={(event) => open(event.currentTarget)}
    >
      {t('settings')}
    </button>
  );
}

export function CookieBanner({ children }: { children: ReactNode }) {
  const { state } = useConsent();
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const automatic = !dismissed && (state === 'pending' || state === 'unavailable');

  function close(saved: boolean) {
    setDismissed(!saved);
    setTrigger(null);
    trigger?.focus({ preventScroll: true });
  }

  return (
    <OpenSettings value={state === 'disabled' ? null : setTrigger}>
      {children}
      {(automatic || trigger) && <CookieBar editing={!!trigger} close={close} />}
    </OpenSettings>
  );
}

function CookieBar({ editing, close }: { editing: boolean; close: (saved: boolean) => void }) {
  const t = useTranslations('consent');
  const { state, choose } = useConsent();
  const bar = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const element = bar.current;
    if (!element) return () => {};
    const root = element.ownerDocument.documentElement;
    const update = () =>
      root.style.setProperty('--cookie-bar-height', `${element.getBoundingClientRect().height}px`);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => {
      observer.disconnect();
      root.style.removeProperty('--cookie-bar-height');
    };
  }, []);
  useLayoutEffect(() => {
    if (editing) bar.current?.focus({ preventScroll: true });
  }, [editing]);

  function save(allow: boolean) {
    if (choose(allow)) close(true);
  }

  return (
    <>
      <div aria-hidden="true" className="h-[var(--cookie-bar-height,0px)]" />
      <aside
        ref={bar}
        tabIndex={-1}
        aria-label={t('title')}
        onKeyDown={(event) => {
          if (event.key === 'Escape') close(false);
        }}
        className="fixed inset-x-0 bottom-0 z-50 max-h-[70dvh] overflow-y-auto overscroll-contain border-t border-divider bg-popover pb-[env(safe-area-inset-bottom)] text-popover-foreground shadow-[0_-4px_20px_rgb(0_0_0/0.06)] focus-visible:-outline-offset-2"
      >
        <div className="mx-auto flex max-w-[1440px] flex-col gap-3 px-4 py-4 sm:px-6 lg:flex-row lg:items-center lg:gap-8 lg:px-10 lg:py-5">
          <div className="flex min-w-0 flex-1 items-center gap-4">
            <Cookie aria-hidden className="hidden size-6 shrink-0 text-brand-teal lg:block" />
            <div className="min-w-0 text-[13px] leading-5 wrap-anywhere text-on-surface-variant sm:text-sm sm:leading-6">
              <p>
                {t('description')}{' '}
                <span className="inline-flex max-w-full flex-wrap gap-x-3 font-medium text-foreground underline-offset-4">
                  <Link href="/legal/cookie" prefetch={false} className="underline">
                    {t('cookie')}
                  </Link>
                  <Link href="/legal/privacy" prefetch={false} className="underline">
                    {t('privacy')}
                  </Link>
                </span>
              </p>
              {state === 'gpc' && <p role="status">{t('gpc')}</p>}
              {state === 'unavailable' && <p role="alert">{t('unavailable')}</p>}
            </div>
          </div>
          <div className="flex items-center justify-end gap-2 lg:shrink-0">
            {state !== 'gpc' && (
              <div className="grid flex-1 grid-cols-2 gap-3 lg:min-w-72">
                <Button variant="outline" className="min-h-11 px-3" onClick={() => save(false)}>
                  {t('reject')}
                </Button>
                <Button className="min-h-11 px-3" onClick={() => save(true)}>
                  {t('accept')}
                </Button>
              </div>
            )}
            {(editing || state === 'unavailable') && (
              <Button
                variant="ghost"
                size="icon"
                className="shrink-0"
                aria-label={t('close')}
                onClick={() => close(false)}
              >
                <X aria-hidden />
              </Button>
            )}
          </div>
        </div>
      </aside>
    </>
  );
}
