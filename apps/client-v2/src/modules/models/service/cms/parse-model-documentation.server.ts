import 'server-only';
import { showcaseExample } from '../../showcase-contract';
import { parseReferenceValues, referenceValue } from './parse-reference-values.server';
import {
  parseModelPageContent,
  validatePlaygroundInputs,
  type ModelPageContent,
} from '../../../model-content';
import type { PublishedModel } from '../../published-model-contract';
import { ContentReadError, materializeContentMedia } from '../../../../lib/content/server';
import { invalidModel, list, record, text, verbatim } from './model-values.server';

interface DocumentationContext {
  model: PublishedModel;
  locale: string;
  source: Record<string, unknown>;
  preview: boolean;
}

export function parseModelDocumentation(
  value: unknown,
  input: DocumentationContext,
): ModelPageContent | null {
  try {
    return parseDocumentation(value, input);
  } catch (error) {
    if (input.preview && error instanceof ContentReadError && error.reason === 'invalid-response')
      return null;
    throw error;
  }
}

function parseDocumentation(
  value: unknown,
  { model, locale, source, preview }: DocumentationContext,
): ModelPageContent | null {
  if (value === null) return null;
  const media = record(source.media);
  const reference = record(
    materializeContentMedia(value, media, { preview, path: 'parameterReference', format: 'url' }),
  );
  const scenarios = list(reference.scenarios ?? [], parseScenario, 100);
  if (new Set(scenarios.map((scenario) => scenario.key)).size !== scenarios.length) invalidModel();
  const defaultScenarioKey =
    reference.defaultScenarioKey == null
      ? (scenarios[0]?.key ?? '')
      : text(reference.defaultScenarioKey, 120);
  if (scenarios.length > 0 && !scenarios.some((scenario) => scenario.key === defaultScenarioKey))
    invalidModel();
  try {
    const page = parseModelPageContent({
      ...referenceIdentity(model, locale),
      ...referenceControls(model, { reference, scenarios, defaultScenarioKey }),
      ...referenceSupporting(model),
    });
    for (const scenario of scenarios)
      if (!validatePlaygroundInputs(page, scenario.values, scenario.key).ok) invalidModel();
    return page;
  } catch {
    return invalidModel();
  }
}

function parseScenario(entry: unknown) {
  const scenario = record(entry);
  return {
    key: text(scenario.key, 120),
    title: text(scenario.title, 256),
    description: verbatim(scenario.description ?? ''),
    values: parseReferenceValues(scenario.values),
    inputConstraints:
      scenario.inputConstraints == null
        ? undefined
        : list(scenario.inputConstraints, (constraint) =>
            Object.fromEntries(
              Object.entries(record(constraint)).filter(
                ([key, metadata]) => key !== 'id' && metadata !== null,
              ),
            ),
          ),
  };
}

function referenceIdentity(model: PublishedModel, locale: string) {
  const kind = model.modelKind;
  return {
    schemaVersion: 1,
    id: model.id,
    translationKey: model.id,
    slug: model.slug,
    locale,
    modelName: model.name,
    modelId: model.modelId,
    developer: model.developer,
    category: kind === 'embedding' ? 'text' : kind,
    serviceStatus: 'reference',
    statusNote: '',
    hero: { title: model.name, summary: model.summary, badges: [] },
    overview: { title: model.name, body: model.summary },
    updatedAt: model.contentUpdatedAt,
  };
}
function referenceControls(
  model: PublishedModel,
  {
    reference,
    scenarios,
    defaultScenarioKey,
  }: {
    reference: Record<string, unknown>;
    scenarios: ReturnType<typeof parseScenario>[];
    defaultScenarioKey: string;
  },
) {
  return {
    variants: scenarios.map((scenario) => ({
      key: scenario.key,
      label: scenario.title,
      modelId: model.modelId,
      description: scenario.description,
      inputConstraints: scenario.inputConstraints,
    })),
    defaultVariantKey: defaultScenarioKey,
    examples: [
      ...scenarios.map((scenario) => ({
        key: `scenario-${scenario.key}`,
        variantKey: scenario.key,
        title: scenario.title,
        description: scenario.description,
        prompt: typeof scenario.values.prompt === 'string' ? scenario.values.prompt : '',
        mediaType: 'none',
        settings: scenario.values,
      })),
      ...model.showcase.map(showcaseExample),
    ],
    playground: {
      profileId: 'parameter-reference',
      taskLabel: '',
      fields: list(reference.fields, parseField),
    },
  };
}
function parseField(entry: unknown) {
  const field: Record<string, unknown> = {
    ...record(entry),
    required: record(entry).required ?? false,
  };
  return field.defaultValue === undefined
    ? field
    : { ...field, defaultValue: referenceValue(field.defaultValue) };
}
function referenceSupporting(model: PublishedModel) {
  return {
    highlights: [],
    useCases: [],
    limitations: [],
    specifications: [],
    relatedModels: [],
    faq: model.faq,
    pricing: { kind: 'unconfirmed', note: '', rows: [] },
    integration: { title: '', body: '', steps: [] },
    publicSources: [],
    seo: {
      title: model.seo.title,
      description: model.seo.description,
      noindex: !model.seo.allowIndex,
    },
    publishedTranslations: model.translations.map((entry) => ({
      locale: entry.locale,
      slug: entry.slug,
    })),
  };
}
