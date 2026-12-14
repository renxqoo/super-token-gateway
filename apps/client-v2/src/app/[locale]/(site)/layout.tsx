import { PublishedSocialLinks } from '../../../modules/site';
import { readAvailableContent } from '../../../lib/content/server';
import { getPublishedSite } from '../../../modules/site/server';
import { getPageInterface } from '../../../i18n/server';
import type { ReactNode } from 'react';
import { Suspense } from 'react';
import { SiteFrame } from '../../../components/layout/site-frame';
import { PublishedModelFooter } from '../../../modules/models/footer';
import { getModelFooterGroups } from '../../../modules/models/server';
import { readPublicLocale } from './published-pages';
import { Link } from '../../../lib/navigation';
import { CookieBanner } from '../../../modules/consent';
import { PublishedAnnouncements } from '../published-announcements';

export default function PublicLayout({ children }: { children: ReactNode }) {
  return (
    <CookieBanner>
      <PublishedAnnouncements />
      <SiteFrame
        socialLinks={
          <Suspense fallback={null}>
            <SocialLinks />
          </Suspense>
        }
        legalLinks={
          <Suspense fallback={null}>
            <LegalLinks />
          </Suspense>
        }
        modelDirectory={
          <Suspense fallback={<PublishedModelFooter groups={null} />}>
            <ModelDirectory />
          </Suspense>
        }
      >
        {children}
      </SiteFrame>
    </CookieBanner>
  );
}

async function ModelDirectory() {
  const groups = await getModelFooterGroups(await readPublicLocale());
  return <PublishedModelFooter groups={groups} />;
}

async function LegalLinks() {
  const locale = await readPublicLocale();
  const publication = await getPageInterface(locale);
  const links = publication.legalLinks.map((link) => ({
    path: `/legal/${link.slug}`,
    title: link.title,
    language: link.locale,
  }));
  if (links.length === 0) return null;
  return (
    <ul className="flex flex-col items-start gap-2">
      {links.map((link) => (
        <li key={link.path} className="min-w-0 max-w-full">
          <Link
            href={link.path}
            lang={link.language}
            prefetch={false}
            className="inline-flex max-w-full items-center rounded-sm py-0.5 wrap-anywhere transition-colors hover:text-white focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
          >
            {link.title}
          </Link>
        </li>
      ))}
    </ul>
  );
}

async function SocialLinks() {
  const site = await readAvailableContent(getPublishedSite(await readPublicLocale()));
  return site ? <PublishedSocialLinks links={site.footer.socialLinks} /> : null;
}
