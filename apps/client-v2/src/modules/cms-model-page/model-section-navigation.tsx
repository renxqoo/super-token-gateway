'use client';

import { useTranslations } from 'next-intl';
import type { ModelPageContent } from '../model-content';
import { safeContentUrl } from './content-utils';

export function ModelSectionNavigation({
  page,
  showExamples = true,
}: {
  page: ModelPageContent;
  showExamples?: boolean;
}) {
  const t = useTranslations('cmsModel');
  const sections = [
    { id: 'model-variants', label: 'modelVariants', visible: page.variants.length > 0 },
    { id: 'model-examples', label: 'examples', visible: showExamples && page.examples.length > 0 },
    {
      id: 'model-sources',
      label: 'sources',
      visible: page.publicSources.some((source) => !!safeContentUrl(source.url)),
    },
  ].filter((section) => section.visible);
  if (sections.length === 0) return null;
  return (
    <nav
      aria-label={t('pageContents')}
      className="sticky top-0 z-30 mt-6 min-w-0 border-y bg-background py-3"
    >
      <div className="flex gap-1 overflow-x-auto">
        {sections.map((section) => (
          <a
            key={section.id}
            id={`navigation-${section.id}`}
            href={`#${section.id}`}
            className="inline-flex min-h-11 shrink-0 items-center rounded-control px-4 py-2.5 text-sm font-medium text-muted-foreground hover:bg-secondary hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring"
          >
            {t(section.label)}
          </a>
        ))}
      </div>
    </nav>
  );
}
