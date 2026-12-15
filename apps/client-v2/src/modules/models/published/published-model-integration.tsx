import { headingModel } from '../model-heading';
import { getDocumentationHref } from '../../../lib/documentation';
import { cookies } from 'next/headers';
import { PREVIEW_COOKIE } from '../../model-content';
import { getTranslations } from 'next-intl/server';
import { type PublishedModel } from '../published-model-contract';
import { matchesRequestExample } from '../integration/integration-contract';
import { ContentRichText } from '../../../components/content';
import { ModelIntegrationBrowser } from '../integration/model-integration-browser';
import { readModelIntegrations } from '../service/cms/read-model-integrations.server';
import { readAvailableContent } from '../../../lib/content/server';
import { Icon } from '../../../components/ui/icon';
import { PublishedLink } from '../../site';
import { cn } from '../../../lib/cn';

export async function renderPublishedModelIntegration({
  model,
  locale,
  preview = false,
}: {
  model: PublishedModel;
  locale: string;
  preview?: boolean;
}) {
  const [t, labels, reference, example] = await Promise.all([
    getTranslations({ locale, namespace: 'modelDetail.integration' }),
    getTranslations({ locale, namespace: 'modelSections' }),
    getTranslations({ locale, namespace: 'cmsModel' }),
    initialExample(model, locale, preview),
  ]);
  const documentationUrl = documentationLink(model, example?.documentationUrl, locale);
  const name = headingModel(model.name);
  const steps = [
    { title: labels('keyStep'), body: t('steps.key.description') },
    { title: labels('inputStep'), body: labels('inputHelp', { id: model.modelId }) },
    { title: labels('sendStep'), body: labels('sendHelp') },
  ];
  const guide = model.integrationGuide && (
    <div className="min-w-0 max-w-3xl wrap-anywhere">
      <ContentRichText content={model.integrationGuide} />
    </div>
  );
  const instructions = (
    <>
      <ol className="relative space-y-5 ps-9 before:absolute before:start-3.5 before:top-2 before:bottom-2 before:w-px before:border-s before:border-dashed before:border-outline-variant">
        {steps.map((step, index) => (
          <li key={step.title} className="relative">
            <span
              aria-hidden="true"
              className={cn(
                'font-mono-tabular absolute -start-9 top-0.5 flex size-7 items-center justify-center rounded-full text-[11px] font-bold',
                index === 0
                  ? 'bg-primary text-primary-foreground'
                  : 'bg-surface-high text-foreground',
              )}
            >
              {String(index + 1).padStart(2, '0')}
            </span>
            <h3 className="text-sm font-bold text-foreground">{step.title}</h3>
            <p className="mt-1 text-sm leading-relaxed wrap-anywhere text-on-surface-variant">
              {step.body}
            </p>
          </li>
        ))}
      </ol>
      <div className="mt-6 flex flex-wrap items-center gap-x-5 gap-y-3">
        <PublishedLink
          link={{ kind: 'action', action: 'console', section: 'keys', label: t('manageKeys') }}
          className={actionStyle}
        >
          <span>{t('manageKeys')}</span>
          <Icon name="arrow-up-right" className="rtl:rotate-180 [&_svg]:size-3.5" />
        </PublishedLink>
        <a href={documentationUrl} className={actionStyle}>
          {reference('readDocs')}
          <Icon name="arrow-up-right" className="rtl:rotate-180 [&_svg]:size-3.5" />
        </a>
      </div>
    </>
  );
  return (
    <section
      aria-labelledby="model-integration-title"
      className={cn(
        ['image', 'video'].includes(model.modelKind) &&
          'rounded-3xl bg-card p-6 ambient-shadow sm:p-7 lg:p-9',
      )}
    >
      <h2
        id="model-integration-title"
        className="mb-8 font-heading text-2xl font-extrabold tracking-tight wrap-anywhere text-foreground"
      >
        {labels('integrationTitle', name)}
      </h2>
      {model.requestExamples.length > 0 ? (
        <ModelIntegrationBrowser
          key={`${model.id}:${model.revision}:${locale}`}
          slug={model.slug}
          locale={locale}
          modelId={model.modelId}
          examples={model.requestExamples}
          preview={preview}
          dataUpdatedAt={Date.now()}
          initial={example}
          instructions={instructions}
          exampleTitle={labels('exampleTitle', name)}
        />
      ) : (
        <div className={guide ? 'grid grid-cols-1 items-start gap-8 lg:grid-cols-2' : 'max-w-3xl'}>
          <div className="min-w-0">{instructions}</div>
          {guide}
        </div>
      )}
      {guide && model.requestExamples.length > 0 && (
        <details className="mt-6 border-t border-border pt-4">
          <summary className="w-fit cursor-pointer py-2 text-sm font-semibold text-brand-secondary focus-visible:outline-2 focus-visible:outline-ring">
            {reference('apiDocumentation')}
          </summary>
          {guide}
        </details>
      )}
    </section>
  );
}

const actionStyle =
  'inline-flex min-h-10 items-center gap-1.5 text-sm font-semibold text-brand-secondary underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring';

function documentationLink(model: PublishedModel, link: string | null | undefined, locale: string) {
  return model.documentationUrl ?? link ?? getDocumentationHref(locale);
}

async function loadExamples(slug: string, locale: string, preview: boolean) {
  const grant = preview ? (await cookies()).get(PREVIEW_COOKIE)?.value : undefined;
  if (preview && grant === undefined) return null;
  return readAvailableContent(readModelIntegrations(slug, locale, { selection: {}, grant }));
}

async function initialExample(model: PublishedModel, locale: string, preview: boolean) {
  if (model.requestExamples.length === 0) return null;
  const initial = await loadExamples(model.slug, locale, preview);
  return initial?.modelId === model.modelId && matchesRequestExample(model.requestExamples, initial)
    ? initial
    : null;
}
