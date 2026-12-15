import type { PublicLink } from '../site';
import type {
  PublicAnnouncement as CmsAnnouncement,
  PublicAnnouncements,
} from '../../lib/content/contracts.generated';

export interface PublicAnnouncement extends Omit<CmsAnnouncement, 'link'> {
  link: PublicLink | null;
}

export interface AnnouncementFeed extends Omit<PublicAnnouncements, 'announcements'> {
  announcements: PublicAnnouncement[];
}

export interface AnnouncementSnapshot {
  feed: AnnouncementFeed | null;
  now: number;
}
