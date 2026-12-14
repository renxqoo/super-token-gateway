import { localizedPath } from '../../lib/localized-path';
import 'server-only';

import { createTranslator } from 'next-intl';
import { ContentReadError, readAvailableContent } from '../../lib/content/server';
import { getLocaleMessages } from '../../i18n/server';
import { hasMessageNamespace } from '../../i18n/message-contract';
import { type PublishedModelCard } from '../models';
import {
  getPublishedModel,
  getPublishedModels,
  matchesRequestExample,
  readModelCatalog,
  readModelIntegrations,
  readPublishedModelsQuery,
} from '../models/server';
import {
  projectTextPlayground,
  projectAudioPlayground,
  projectPlaygroundModel,
  projectVisualPlayground,
} from '../playground/server';
import type { CreationKind, CreationData, CreationModel, CreationQuery } from './contract';

export function readCreationQuery(
  params: Record<string, string | string[] | undefined>,
): CreationQuery {
  if (
    Object.keys(params).some(
      (key) => !['model', 'kind', 'page', 'continuation', 'showcase'].includes(key),
    )
  )
    reject();
  validateCreationContinuation(params);
  const { model, kind, page } = params;
  if (Object.values(params).some(Array.isArray)) reject();
  if (
    model !== undefined &&
    (typeof model !== 'string' || model.length > 120 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(model))
  )
    reject();
  if (
    kind !== undefined &&
    kind !== 'image' &&
    kind !== 'video' &&
    kind !== 'audio' &&
    kind !== 'text'
  )
    reject();
  const query = readPublishedModelsQuery(page !== undefined ? { page } : {});
  return {
    model: typeof model === 'string' ? model : undefined,
    kind,
    page: query.page ?? 1,
  };
}

export async function readCreation(locale: string, query: CreationQuery): Promise<CreationData> {
  const [messages, selection] = await Promise.all([
    getLocaleMessages(locale),
    readSelection(locale, query),
  ]);
  if (!['creation', 'playground'].every((namespace) => hasMessageNamespace(messages, namespace)))
    throw new ContentReadError('invalid-response');
  const { model, kind, publication, catalog } = selection;
  const candidates = publication.docs.filter((entry) => entry.modelKind === kind);
  const result: CreationData = {
    kind,
    query,
    models: candidates.map(creationModel),
    totalModels: publication.totalDocs,
    selectedModel: model
      ? {
          ...creationModel(model),
          apiHref: studioDocumentation(model, locale),
        }
      : null,
    page: publication.page,
    hasNextPage: publication.hasNextPage,
    hasPrevPage: publication.hasPrevPage,
  };
  if (!model) return result;
  const context = projectPlaygroundModel(model, catalog, locale);
  const price = selectedPrice(context);
  if (result.selectedModel && price) result.selectedModel.price = price;
  if (kind === 'text') result.chat = projectTextPlayground(context);
  else if (kind === 'audio') result.audio = projectAudioPlayground(context) ?? undefined;
  else {
    const t = createTranslator({ locale, messages, namespace: 'playground' });
    result.studio = projectVisualPlayground(kind, context, {
      resolution: t('resolution'),
      aspectRatio: t('aspectRatio'),
      durationInSeconds: t('durationInSeconds'),
    });
    result.studio.model.name = model.name;
  }
  await addStudioResources(result, model, locale);
  return result;
}

async function addStudioResources(
  result: CreationData,
  model: Awaited<ReturnType<typeof getPublishedModel>>,
  locale: string,
) {
  const workspace = result.studio ?? result.chat ?? result.audio;
  if (!workspace) return;
  const [example, animation] = await Promise.all([
    model.requestExamples.length > 0 ? readCurlExample(model, locale) : undefined,
    result.studio?.capabilities?.kind === 'image'
      ? readAvailableContent(readAnimationTarget(locale))
      : null,
  ]);
  if (example) workspace.model.curlExample = example;
  if (animation && result.studio) result.studio.animation = animation;
}

async function readCurlExample(
  model: Awaited<ReturnType<typeof getPublishedModel>>,
  locale: string,
) {
  const selection = await readAvailableContent(readModelIntegrations(model.slug, locale, {}));
  if (
    !selection ||
    selection.modelId !== model.modelId ||
    !matchesRequestExample(model.requestExamples, selection)
  )
    return null;
  return selection.examples.find((item) => item.key === 'curl')?.code ?? null;
}

function selectedPrice(context: ReturnType<typeof projectPlaygroundModel>) {
  const price =
    context.detail?.pricingStatus === 'available' ? context.detail.directoryPrice : null;
  if (price && (price.kind === 'single' || price.kind === 'token')) {
    const rate = price.kind === 'single' ? price.rate : price.input;
    return {
      micro: rate.priceMicro,
      unit: rate.unit,
      discount: price.discount,
    };
  }
  return null;
}

async function readSelection(locale: string, query: CreationQuery) {
  const model = query.model ? await getPublishedModel(locale, query.model) : null;
  const kind = selectedKind(model, query);
  const [publication, selectedCatalog] = await Promise.all([
    getPublishedModels(locale, {
      ...(kind === 'audio' ? { category: kind } : { output: kind }),
      sort: 'order',
      limit: 20,
      page: query.page,
    }),
    model ? readModelCatalog(model.modelId, undefined, locale) : null,
  ]);
  if (model && selectedCatalog) return { model, kind, publication, catalog: selectedCatalog };
  const selected = await defaultModel(locale, kind, publication);
  return {
    model: selected?.model ?? null,
    kind,
    publication,
    catalog: selected?.catalog ?? { status: 'unavailable' as const },
  };
}

function creationModel(model: PublishedModelCard): CreationModel {
  return {
    slug: model.slug,
    name: model.name,
    developer: model.developer,
    summary: model.summary,
    logo: (model.logo ?? model.developerLogo)?.url ?? null,
    badges: (['new', 'hot'] as const).flatMap((kind) => {
      const tag = model.tags.find(({ key }) => key === kind);
      return tag ? [{ kind, label: tag.name }] : [];
    }),
  };
}

function reject(): never {
  throw new ContentReadError('rejected');
}

function selectedKind(
  model: Awaited<ReturnType<typeof getPublishedModel>> | null,
  query: CreationQuery,
) {
  if (!model) return query.kind ?? 'image';
  const kind = model.modelKind;
  if (kind !== 'image' && kind !== 'video' && kind !== 'audio' && kind !== 'text') reject();
  if (query.kind && query.kind !== kind) reject();
  return kind;
}

async function defaultModel(
  locale: string,
  kind: CreationKind,
  initial: Awaited<ReturnType<typeof getPublishedModels>>,
) {
  let publication = initial;
  while (true) {
    const candidates = publication.docs.filter((entry) => entry.modelKind === kind);
    if (candidates.length > 0) {
      const first = await readCandidate(locale, candidates[0], kind);
      if (executable(first, kind) || first.catalog.status === 'unavailable') return first;
      const alternatives = await Promise.all(
        candidates
          .slice(1, 4)
          .map((card) => readAvailableContent(readCandidate(locale, card, kind))),
      );
      return alternatives.find((candidate) => candidate && executable(candidate, kind)) ?? first;
    }
    if (!publication.hasNextPage) return null;
    publication = await getPublishedModels(locale, {
      ...(kind === 'audio' ? { category: kind } : { output: kind }),
      sort: 'order',
      limit: 20,
      page: publication.page + 1,
    });
  }
}

function validateCreationContinuation(params: Record<string, string | string[] | undefined>) {
  for (const key of ['continuation', 'showcase']) {
    const value = params[key];
    if (
      value !== undefined &&
      (typeof value !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value))
    )
      reject();
  }
}

async function readCandidate(locale: string, card: PublishedModelCard, kind: CreationKind) {
  const [model, catalog] = await Promise.all([
    getPublishedModel(locale, card.slug),
    readModelCatalog(card.modelId, undefined, locale),
  ]);
  if (model.modelId !== card.modelId || model.slug !== card.slug || model.modelKind !== kind)
    throw new ContentReadError('invalid-response');
  return { model, catalog, locale };
}

function executable(
  { model, catalog, locale }: Awaited<ReturnType<typeof readCandidate>>,
  kind: CreationKind,
) {
  const context = projectPlaygroundModel(model, catalog, locale);
  if (kind === 'text') return projectTextPlayground(context).model.availability === undefined;
  if (kind === 'audio')
    return Boolean(projectAudioPlayground(context)?.capabilities?.operations.length);
  return Boolean(projectVisualPlayground(kind, context, emptyLabels).capabilities);
}

const emptyLabels = { resolution: '', aspectRatio: '', durationInSeconds: '' };

async function readAnimationTarget(locale: string) {
  const models = await getPublishedModels(locale, {
    input: 'image',
    output: 'video',
    sort: 'order',
    limit: 12,
  });
  const candidates = models.docs
    .filter((model) => model.modelKind === 'video' && model.inputModalities.includes('image'))
    .slice(0, 4);
  const choices = await Promise.all(
    candidates.map((card) => readAvailableContent(readCandidate(locale, card, 'video'))),
  );
  for (const choice of choices) {
    if (!choice) continue;
    const video = projectVisualPlayground(
      'video',
      projectPlaygroundModel(choice.model, choice.catalog, locale),
      emptyLabels,
    );
    const { capabilities } = video;
    if (
      capabilities?.kind === 'video' &&
      capabilities.references > 0 &&
      !capabilities.motionReference
    )
      return { model: video.model, capabilities };
  }
  return null;
}

function studioDocumentation(model: Awaited<ReturnType<typeof getPublishedModel>>, locale: string) {
  if (model.requestExamples.length > 0 || model.integrationGuide)
    return localizedPath(locale, `/models/${model.slug}#integration`);
  return model.documentationUrl ?? undefined;
}
