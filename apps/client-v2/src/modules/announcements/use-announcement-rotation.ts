'use client';

import { useEffect, useEffectEvent, type RefObject } from 'react';
import { delay } from '../../lib/async';

export function useAnnouncementRotation({
  element,
  count,
  activeId,
  paused,
  advance,
}: {
  element: RefObject<HTMLElement | null>;
  count: number;
  activeId: string | undefined;
  paused: boolean;
  advance: () => void;
}) {
  const rotate = useEffectEvent(advance);
  useEffect(() => {
    const target = element.current;
    if (!target || paused || !activeId || count < 2) return () => {};
    return subscribeRotation(target, rotate);
  }, [element, count, activeId, paused]);
}

function subscribeRotation(target: HTMLElement, rotate: () => void) {
  const media = window.matchMedia('(prefers-reduced-motion: reduce)');
  let hovered = target.matches(':hover');
  let focused = target.contains(document.activeElement);
  let cycle: AbortController | undefined;
  function schedule() {
    cycle?.abort();
    cycle = undefined;
    if (!media.matches && document.visibilityState === 'visible' && !hovered && !focused) {
      cycle = new AbortController();
      void delay(6000, cycle.signal).then(rotate, () => {});
    }
  }
  function mouse(event: MouseEvent) {
    hovered = event.type === 'mouseenter';
    schedule();
  }
  function focus(event: FocusEvent) {
    focused =
      event.type === 'focusin' ||
      (event.relatedTarget instanceof Node && target.contains(event.relatedTarget));
    schedule();
  }
  target.addEventListener('mouseenter', mouse);
  target.addEventListener('mouseleave', mouse);
  target.addEventListener('focusin', focus);
  target.addEventListener('focusout', focus);
  media.addEventListener('change', schedule);
  document.addEventListener('visibilitychange', schedule);
  schedule();
  return () => {
    cycle?.abort();
    target.removeEventListener('mouseenter', mouse);
    target.removeEventListener('mouseleave', mouse);
    target.removeEventListener('focusin', focus);
    target.removeEventListener('focusout', focus);
    media.removeEventListener('change', schedule);
    document.removeEventListener('visibilitychange', schedule);
  };
}
