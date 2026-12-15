import 'server-only';
import { cache } from 'react';
import { readPublicEnvelope, ContentReadError } from '../../../../lib/content/server';
import {
  parseIntegrationExamples,
  normalizeIntegrationSelection,
} from '../../integration/integration-contract';
import { readModelPreviewResponse } from './read-model-preview-response.server';
import { parseContentEnvelope } from '../../../../lib/content/content-envelope';
import { localeCode, modelSlug } from './model-values.server';

const readDefaultPublicIntegrations = cache((slug: string, locale: string) =>
  loadModelIntegrations(slug, locale, {}),
);

export function readModelIntegrations(
  slug: string,
  locale: string,
  options: {
    selection?: { exampleId?: string; recipeKey?: string };
    signal?: AbortSignal;
    grant?: string;
  },
) {
  const { selection = {}, signal, grant } = options;
  if (!signal && grant === undefined && Object.keys(selection).length === 0)
    return readDefaultPublicIntegrations(slug, locale);
  return loadModelIntegrations(slug, locale, options);
}

async function loadModelIntegrations(
  slug: string,
  locale: string,
  {
    selection = {},
    signal,
    grant,
  }: {
    selection?: { exampleId?: string; recipeKey?: string };
    signal?: AbortSignal;
    grant?: string;
  },
) {
  modelSlug(slug);
  localeCode(locale);
  let normalized;
  try {
    normalized = normalizeIntegrationSelection(selection);
  } catch {
    throw new ContentReadError('rejected');
  }
  const query = { locale, ...normalized };
  const { data } =
    grant === undefined
      ? await readPublicEnvelope(`/v1/public/models/${slug}/integrations`, query, signal)
      : parseContentEnvelope(
          (await readModelPreviewResponse({ slug, locale, selection: normalized }, grant, signal))
            .value,
          locale,
        );
  try {
    const examples = parseIntegrationExamples(data);
    for (const [key, value] of Object.entries(selection))
      if (Reflect.get(examples, key) !== value) throw new ContentReadError('invalid-response');
    return examples;
  } catch {
    throw new ContentReadError('invalid-response');
  }
}
