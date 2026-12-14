import type { AnnouncementFeed } from './announcement-contract';
import { scheduleDeadline } from '../../lib/schedule-deadline';

export function subscribeAnnouncementClock(
  feed: AnnouncementFeed | null,
  publish: (now: number) => void,
  refresh: () => void,
) {
  let active = true;
  let cancelDeadline: (() => void) | undefined;
  function clearTimer() {
    cancelDeadline?.();
    cancelDeadline = undefined;
  }
  function update() {
    clearTimer();
    if (!active || document.visibilityState !== 'visible') return;
    const now = Date.now();
    publish(now);
    if (!active) return;
    const boundaries = feed
      ? [feed.nextChangeAt, ...feed.announcements.map((item) => item.endsAt)]
          .filter((value): value is string => value !== null)
          .map(Date.parse)
          .filter((value) => value > now)
      : [];
    if (boundaries.length === 0) return;
    const boundary = Math.min(...boundaries);
    cancelDeadline = scheduleDeadline(boundary, () => {
      update();
      if (active && document.visibilityState === 'visible') refresh();
    });
  }
  function onVisibility() {
    update();
    if (active && document.visibilityState === 'visible') refresh();
  }
  update();
  document.addEventListener('visibilitychange', onVisibility);
  return () => {
    active = false;
    clearTimer();
    document.removeEventListener('visibilitychange', onVisibility);
  };
}
