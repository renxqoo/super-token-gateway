import { SiteFrame } from '../../components/layout/site-frame';
import { ContentEmpty } from '../../components/content/content-empty';
import { PublishedAnnouncements } from './published-announcements';

export default function NotFound() {
  return (
    <>
      <PublishedAnnouncements />
      <SiteFrame>
        <ContentEmpty page variant="not-found" />
      </SiteFrame>
    </>
  );
}
