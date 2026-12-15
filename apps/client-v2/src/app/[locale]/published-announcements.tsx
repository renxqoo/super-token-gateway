import 'server-only';
import { Suspense } from 'react';
import { locale as readLocale } from 'next/root-params';
import { AnnouncementBar } from '../../modules/announcements';
import { getAnnouncementSnapshot } from '../../modules/announcements/server';

export function PublishedAnnouncements() {
  return (
    <Suspense fallback={null}>
      <AnnouncementContent />
    </Suspense>
  );
}

async function AnnouncementContent() {
  const locale = await readLocale();
  if (!locale) return null;
  return <AnnouncementBar initial={await getAnnouncementSnapshot(locale)} />;
}
