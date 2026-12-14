import { Fragment, type ReactNode } from 'react';
import type { PublicHome } from './published-home-contract';
import { HomeUiProvider } from './home-ui-provider';
import { HomeHero } from './home-hero';
import { HomeAggregatorBento, HomeControl } from './home-control';
import { HomeClosing } from './home-closing';
import { HomeExplore } from './home-explore';
import { HomeFaq } from './home-faq';
import { HomeWalkthrough } from './home-walkthrough';
import { ContentEmpty } from '../../components/content/content-empty';

export function HomePage({
  home,
  modelTotal,
  apiBaseUrl,
  children,
  providers,
  api,
  pricing,
  news,
  hero,
  structuredData,
  emptyVariant = 'empty',
}: {
  home: PublicHome | null;
  emptyVariant?: 'empty' | 'unavailable';
  apiBaseUrl?: string | null;
  modelTotal?: Promise<number | null>;
  hero?: ReactNode;
  structuredData?: string | null;
  children?: ReactNode;
  providers?: ReactNode;
  api?: ReactNode;
  pricing?: ReactNode;
  news?: ReactNode;
}) {
  return (
    <HomeUiProvider>
      <main id="main" className={home ? 'bg-canvas' : 'bg-canvas pt-28'}>
        {structuredData && (
          <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: structuredData }} />
        )}
        {home ? (
          <>
            {hero ?? (
              <HomeHero
                hero={home.hero}
                modelTotal={modelTotal}
                dock={!home.discovery.hidden && children}
              />
            )}
            <div className="group/examples">
              {orderedSections(home, {
                unifiedApi: <HomeAggregatorBento section={home.unifiedApi} />,
                providers,
                benefits: <HomeControl home={home} />,
                walkthrough: (
                  <div id="api-example">
                    <HomeWalkthrough apiBaseUrl={apiBaseUrl} {...home.walkthrough} />
                  </div>
                ),
                apiExamples: api,
                pricing,
                faq: <HomeFaq home={home} />,
                explore: home.explore && <HomeExplore section={home.explore} />,
                news,
                closing: <HomeClosing home={home} />,
              })}
            </div>
          </>
        ) : (
          <>
            <div className="mx-auto max-w-[1232px] px-6 py-12">
              <ContentEmpty heading="h1" variant={emptyVariant} />
            </div>
            {children}
          </>
        )}
      </main>
    </HomeUiProvider>
  );
}

type SectionKey = Exclude<
  keyof PublicHome,
  'revision' | 'contentUpdatedAt' | 'locale' | 'hero' | 'discovery' | 'seo' | 'translations'
>;

function orderedSections(home: PublicHome, sections: Record<SectionKey, ReactNode>) {
  return Object.keys(sections)
    .filter((key): key is SectionKey => Object.hasOwn(sections, key))
    .filter((key) => home[key] && !home[key]?.hidden)
    .toSorted(
      (left, right) =>
        (home[left]?.sortOrder ?? Number.MAX_SAFE_INTEGER) -
        (home[right]?.sortOrder ?? Number.MAX_SAFE_INTEGER),
    )
    .map((key) => <Fragment key={key}>{sections[key]}</Fragment>);
}
