import type { ReactNode } from 'react';
import { ModelParametersTable } from './model-parameters-table';
import type { getTranslations } from 'next-intl/server';
import { ContentRichText } from '../../../components/content';
import type { PublishedModel } from '../published-model-contract';
import { ModelCapabilities } from '../capabilities/model-capabilities';
import { ModelBusinessTags } from '../model-business-tags';

type Translator = Awaited<ReturnType<typeof getTranslations>>;

function modelFacts({
  messages,
  model,
  t,
  formattingLocale,
}: {
  model: PublishedModel;
  messages: Translator;
  t: Translator;
  formattingLocale: string;
}) {
  const format = new Intl.NumberFormat(formattingLocale);
  const facts: { label: string; value: ReactNode }[] = [];
  const specs = model.specifications;
  function add(label: string, value: ReactNode) {
    if (value != null && value !== '') facts.push({ label, value });
  }
  function addNumber(label: string, value: number | null) {
    if (value != null) add(label, format.format(value));
  }
  for (const scope of ['input', 'output'] as const) {
    if (model[`${scope}Modalities`].length > 0) {
      add(
        t(`overview.${scope}`),
        <ModelCapabilities model={model} variant="inline" scope={scope} emptyBehavior="hidden" />,
      );
    }
  }
  for (const [label, count] of [
    [t('overview.context'), specs.contextWindowTokens],
    [messages('modelSections.maxInputTokens'), specs.maxInputTokens],
    [t('overview.maxOutput'), specs.maxOutputTokens],
  ] as const) {
    if (count != null) add(label, t('tokenCount', { value: format.format(count) }));
  }
  add(
    messages('modelSections.maxResolution'),
    model.modelKind === 'image' ? specs.imageMaxResolution : specs.videoMaxResolution,
  );
  addNumber(messages('modelSections.maxImagesPerRequest'), specs.maxImagesPerRequest);
  addNumber(messages('modelSections.maxDurationSeconds'), specs.videoMaxDurationSeconds);
  if (specs.audioMaxDurationSeconds != null) {
    addNumber(
      `${messages('catalog.publishedModalities.audio')} · ${messages('modelSections.maxDurationSeconds')}`,
      specs.audioMaxDurationSeconds,
    );
  }
  addNumber(messages('modelSections.sampleRateHz'), specs.sampleRateHz);
  addNumber(messages('modelSections.dimensions'), specs.dimensions);
  add(messages('cmsModel.language'), specs.languages.join(' · '));
  if (specs.parameterCountBillions != null)
    add(
      messages('modelSections.parameterCount'),
      <bdi>{format.format(specs.parameterCountBillions)}B</bdi>,
    );
  add(messages('modelSections.license'), specs.licenseName);
  for (const row of model.specificationRows) add(row.label, row.value);
  return facts;
}

export function ModelIntroduction({
  model,
  tags,
  messages,
  t,
  formattingLocale,
}: {
  model: PublishedModel;
  tags: PublishedModel['tags'];
  messages: Translator;
  t: Translator;
  formattingLocale: string;
}) {
  const facts = modelFacts({ model, t, messages, formattingLocale });
  return (
    <div className="min-w-0 rounded-3xl bg-card px-4 py-6 ambient-shadow sm:p-7">
      <h2 className="font-heading text-xl font-bold tracking-tight text-foreground sm:text-2xl">
        README
      </h2>
      {facts.length > 0 && (
        <div className="mt-5 rounded-2xl bg-surface-low p-4">
          <h3 className="sr-only">{t('overview.specifications')}</h3>
          <dl className="grid grid-cols-2 gap-x-5 gap-y-3.5 lg:grid-cols-[repeat(auto-fit,minmax(11rem,1fr))]">
            {facts.map(({ label, value }, position) => (
              <div key={label + position} className="min-w-0">
                <dt className="text-xs font-medium text-on-surface-variant">{label}</dt>
                <dd className="mt-1 text-xs font-semibold wrap-anywhere text-foreground sm:text-sm">
                  {value}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      )}
      <div className="mt-5 text-sm leading-relaxed text-on-surface-variant">
        {model.capabilities.length > 0 && (
          <p className="flex flex-wrap gap-x-3 gap-y-2">
            <ModelCapabilities model={model} variant="inline" scope="features" showLabel />
          </p>
        )}
        <div className="mt-5">
          {model.overview ? (
            <ContentRichText content={model.overview} />
          ) : (
            <p className="leading-7">{model.summary}</p>
          )}
        </div>
        {model.strengths && (
          <div className="mt-5 rounded-2xl bg-surface-low p-4 text-foreground">
            <ContentRichText content={model.strengths} />
          </div>
        )}

        <ModelParametersTable
          modelName={model.name}
          documentation={model.documentation}
          messages={messages}
        />
        <div className="mt-5 flex flex-wrap items-center gap-2 empty:hidden">
          <ModelBusinessTags tags={tags} presentation="detail" />
          <ModelCapabilities
            model={model}
            variant="inline"
            scope="tasks"
            inlineStyle="badges"
            emptyBehavior="hidden"
          />
        </div>
      </div>
    </div>
  );
}
