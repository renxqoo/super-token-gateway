'use client';

import { NextIntlClientProvider, useTranslations } from 'next-intl';
import type { ModelPageContent } from '../model-content';
import { contentAsText, safeContentUrl } from './content-utils';
import { CopyButton } from './copy-button';
import { ModelExamples } from './model-examples';
import { ModelSectionNavigation } from './model-section-navigation';
import { ModelVariants } from './model-variants';

export interface ModelDocumentationProps {
  page: ModelPageContent;
  messages: Record<string, string>;
  dateLabels: Record<string, string>;
  showExamples?: boolean;
}

export function ModelDocumentation({ messages, ...props }: ModelDocumentationProps) {
  return (
    <NextIntlClientProvider
      locale={props.page.locale}
      timeZone="UTC"
      messages={{ cmsModel: messages }}
    >
      <ModelDocumentationBody
        key={`${props.page.slug}-${props.page.locale}-${props.page.updatedAt}`}
        {...props}
      />
    </NextIntlClientProvider>
  );
}

function ModelDocumentationBody({
  page,
  dateLabels,
  showExamples = true,
}: Omit<ModelDocumentationProps, 'messages'>) {
  return (
    <div className="min-w-0">
      <DocumentationActions page={page} dateLabels={dateLabels} />
      <ModelSectionNavigation page={page} showExamples={showExamples} />
      <div className="mt-10 grid min-w-0 grid-cols-1 gap-12 md:gap-16">
        <ModelVariants page={page} />
        {showExamples && <ModelExamples examples={page.examples} fields={page.playground.fields} />}
        <DocumentationSources page={page} dateLabels={dateLabels} />
      </div>
    </div>
  );
}

function DocumentationActions({
  page,
  dateLabels,
}: Pick<ModelDocumentationProps, 'page' | 'dateLabels'>) {
  const t = useTranslations('cmsModel');
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start gap-3">
        {page.serviceStatus === 'available' ? (
          <CopyButton label={t('copyId')} text={page.modelId} />
        ) : (
          <p className="w-full text-xs leading-6 text-muted-foreground">
            {t('referenceName')}:{' '}
            <bdi className="font-code" translate="no">
              {page.modelId}
            </bdi>
          </p>
        )}
        <CopyButton label={t('copyContent')} text={contentAsText(page)} />
      </div>
      {dateLabels[page.updatedAt] && (
        <p className="text-xs text-muted-foreground">
          {t('updated', { date: dateLabels[page.updatedAt] })}
        </p>
      )}
    </div>
  );
}

function DocumentationSources({
  page,
  dateLabels,
}: Pick<ModelDocumentationProps, 'page' | 'dateLabels'>) {
  const t = useTranslations('cmsModel');
  const sources = page.publicSources.filter((source) => safeContentUrl(source.url));
  if (sources.length === 0) return null;
  return (
    <section
      id="model-sources"
      aria-labelledby="model-sources-title"
      className="scroll-mt-24 border-t pt-8"
    >
      <h2 id="model-sources-title" className="text-base font-medium">
        {t('sources')}
      </h2>
      <ul className="mt-4 flex flex-wrap gap-x-8 gap-y-4 text-xs text-muted-foreground">
        {sources.map((source, index) => (
          <li key={`${source.url}-${index}`} className="max-w-full">
            <a
              href={safeContentUrl(source.url) ?? undefined}
              className="inline-flex min-h-9 items-center underline underline-offset-4 focus-visible:outline-2"
            >
              {source.label || t('openSource')}
            </a>
            {dateLabels[source.checkedAt] && (
              <p>{t('checked', { date: dateLabels[source.checkedAt] })}</p>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
