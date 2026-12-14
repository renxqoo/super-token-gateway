import type { AnnouncementFeed } from '../../src/modules/announcements';

export function announcementFixture(state: {
  announcements: boolean;
  announcementStartsAt: string | null;
  announcementEndsAt: string | null;
}): AnnouncementFeed {
  if (!state.announcements) return { announcements: [], nextChangeAt: null };
  const now = Date.now();
  const { announcementStartsAt: start, announcementEndsAt: end } = state;
  if (end !== null && Date.parse(end) <= now) return { announcements: [], nextChangeAt: null };
  if (start !== null && Date.parse(start) > now) return { announcements: [], nextChangeAt: start };
  const common = { versionId: 'version-1', updatedAt: '2026-11-10T00:00:00Z', endsAt: end };
  return {
    announcements: [
      {
        ...common,
        id: 'notice-1',
        message: 'Published platform announcement',
        icon: 'megaphone',
        theme: 'brand',
        link: { kind: 'internal', path: '/console/keys', label: 'Manage keys' },
      },
      {
        ...common,
        id: 'notice-2',
        message: 'Published service update',
        icon: 'sparkles',
        theme: 'light',
        link: { kind: 'external', url: 'https://status.oneaster.test', label: 'Service status' },
      },
      {
        ...common,
        id: 'notice-3',
        message: 'Published dark announcement',
        icon: 'info',
        theme: 'dark',
        link: null,
      },
    ],
    nextChangeAt: end,
  };
}
