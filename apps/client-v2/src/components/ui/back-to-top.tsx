'use client';

import { useSyncExternalStore, type RefObject } from 'react';
import { cn } from '../../lib/cn';
import { Button } from './button';
import { Icon } from './icon';

interface BackToTopProps {
  label: string;
  className?: string;
  focusTarget?: RefObject<HTMLElement | null>;
}

export function BackToTop({ label, className, focusTarget }: BackToTopProps) {
  const visible = useSyncExternalStore(
    subscribe,
    () => window.scrollY >= window.innerHeight,
    () => false,
  );
  if (!visible) return null;
  return (
    <Button
      variant="outline"
      size="icon"
      className={cn(
        'fixed right-[max(1.5rem,env(safe-area-inset-right))] bottom-[max(1.5rem,env(safe-area-inset-bottom))] z-40 shadow-sm [&_svg]:size-5',
        className,
      )}
      aria-label={label}
      title={label}
      onClick={() => {
        focusTarget?.current?.focus({ preventScroll: true });
        window.scrollTo({
          top: 0,
          behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches
            ? 'instant'
            : 'smooth',
        });
      }}
    >
      <Icon name="arrow-up" />
    </Button>
  );
}

function subscribe(onChange: () => void) {
  window.addEventListener('scroll', onChange, { passive: true });
  window.addEventListener('resize', onChange);
  return () => {
    window.removeEventListener('scroll', onChange);
    window.removeEventListener('resize', onChange);
  };
}
