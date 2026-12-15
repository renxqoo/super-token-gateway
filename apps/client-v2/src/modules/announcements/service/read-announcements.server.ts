import 'server-only';
import { readAvailableContent, readPublicEnvelope } from '../../../lib/content/server';
import { contentLocale } from '../../site/server';
import { parseAnnouncementFeed } from '../announcement-feed';
export { parseAnnouncementFeed } from '../announcement-feed';

export async function getAnnouncements(locale: string, signal?: AbortSignal) {
  contentLocale(locale);
  const envelope = await readPublicEnvelope('/v1/public/announcements', { locale }, signal);
  return parseAnnouncementFeed(envelope.data);
}

export async function getAnnouncementSnapshot(locale: string) {
  const feed = await readAvailableContent(getAnnouncements(locale));
  return { feed, now: Date.now() };
}
