import 'server-only';

import { showcaseExample } from '../../models';
import type { ModelCatalogResource, PublishedModel } from '../../models/server';
import {
  allowsOperation,
  chatSettings,
  speechVoices,
  type PlaygroundPublication,
} from '../publication';
import {
  operations,
  type PlaygroundModel,
  type PlaygroundExample,
  type VisualCapabilities,
} from '../contract';
import { isSettingField } from '../settings-values';
import { visualReferenceSettings } from './reference-settings.server';

export function playgroundPublication(model: PublishedModel): PlaygroundPublication {
  return {
    modelId: model.modelId,
    kind: model.modelKind,
    inputModalities: model.inputModalities,
    tasks: model.tasks,
    outputModalities: model.outputModalities,
    fields: model.documentation?.playground.fields ?? [],
    maxOutputTokens: model.specifications.maxOutputTokens,
    contextWindowTokens: model.specifications.contextWindowTokens,
  };
}

export function projectPlaygroundModel(
  model: PublishedModel,
  catalog: ModelCatalogResource,
  locale: string,
) {
  const publication = playgroundPublication(model);
  const entry = catalog.status === 'available' ? catalog.detail : null;
  const detail = entry?.modelName === model.modelId && entry.available ? entry : null;
  const identity: PlaygroundModel = {
    id: model.modelId,
    documentId: model.id,
    versionId: model.revision,
    slug: model.slug,
    locale,
    name: model.name || model.modelId,
    logo: (model.logo ?? model.developerLogo)?.url,
    contextWindowTokens: model.specifications.contextWindowTokens,
    referenceFields: publication.fields,
    catalogUnavailable: catalog.status === 'unavailable',
    referenceDraft: localDraft(publication, detail, model.specifications.imageMaxResolution),
    supportsTools: publication.kind === 'text' && model.capabilities.includes('tool-use'),
    chatRates: publication.kind === 'text' ? chatRates(detail) : undefined,
    presets: model.documentation?.examples
      .filter((example) => example.mediaType === 'none' && example.variantKey !== undefined)
      .map(toExample),
  };
  return { model, catalog, detail, identity, publication };
}

type PlaygroundProjection = ReturnType<typeof projectPlaygroundModel>;

function chatRates(detail: PlaygroundProjection['detail']): PlaygroundModel['chatRates'] {
  if (detail?.kind !== 'text' || detail.pricingStatus !== 'available') return undefined;
  const rates = detail.rows.filter((row) => row.unit === 'million_tokens');
  if (!rates.some((row) => row.contextRange)) {
    const quote = detail.textQuote;
    if (!quote?.available || quote.id !== detail.modelName) return undefined;
    const { inputPricePerMillion, outputPricePerMillion } = quote;
    return [{ inputPricePerMillion, outputPricePerMillion }];
  }
  if (!rates.every((row) => row.contextRange && row.tokenDirection)) return undefined;
  const tiers = rates.flatMap((input) => {
    if (input.tokenDirection !== 'input') return [];
    const outputs = rates.filter(
      (row) =>
        row.tokenDirection === 'output' &&
        row.contextRange?.minExclusive === input.contextRange?.minExclusive &&
        row.contextRange?.maxInclusive === input.contextRange?.maxInclusive,
    );
    return outputs.length === 1
      ? [
          {
            inputPricePerMillion: input.priceMicro,
            outputPricePerMillion: outputs[0].priceMicro,
            contextRange: input.contextRange,
          },
        ]
      : [];
  });
  return tiers.length * 2 === rates.length ? tiers : undefined;
}

function localDraft(
  publication: PlaygroundPublication,
  detail: PlaygroundProjection['detail'],
  maximum?: string,
): PlaygroundModel['referenceDraft'] {
  if (publication.fields.some(isSettingField)) return undefined;
  const { kind, tasks, inputModalities: inputs, outputModalities: outputs } = publication;
  if (kind === 'audio' && outputs.includes('audio') && !detail?.audioCapabilities) {
    const modes = (['speech', 'music'] as const).filter((operation) =>
      tasks.includes(`${operation}-generation`),
    );
    return modes.length > 0 ? { kind, operations: modes } : undefined;
  }
  if (kind !== 'image' || detail?.mediaGeneration || !outputs.includes('image')) return undefined;
  const generate = tasks.includes('image-generation') && inputs.includes('text');
  const edit = tasks.includes('image-editing') && inputs.includes('image');
  return generate || edit ? { kind, generate, edit, maximum } : undefined;
}

export function projectVisualPlayground(
  kind: 'image' | 'video',
  { model, catalog, detail, identity, publication }: PlaygroundProjection,
  labels: { resolution: string; aspectRatio: string; durationInSeconds: string },
) {
  const text = allowsOperation(publication, kind === 'image' ? operations.image : operations.video);
  const reference = allowsOperation(
    publication,
    kind === 'image' ? operations.edit : operations.animate,
  );
  const capabilities = availableVisual(detail, { kind, modelId: model.modelId, text, reference });
  const referenceVisual =
    capabilities || publication.fields.some(isSettingField)
      ? undefined
      : availableVisual(detail, {
          kind,
          modelId: model.modelId,
          text: publication.inputModalities.includes('text'),
          reference: publication.inputModalities.includes('image'),
        });
  const settings = visualReferenceSettings(publication, labels, {
    durations: detail?.videoDurations,
    capability: detail?.mediaGeneration,
  });
  return {
    model: {
      ...identity,
      availability: playgroundAvailability(catalog, text || reference, Boolean(capabilities)),
      referenceVisual,
      referenceFields: capabilities ? identity.referenceFields : settings.fields,
      referenceVideoSpecifications: capabilities ? undefined : settings.videoSpecifications,
    },
    capabilities,
    rates: capabilities && detail ? visualRates(kind, detail) : undefined,
    examples: playgroundExamples(model, kind),
  };
}

function visualRates(kind: 'image' | 'video', detail: NonNullable<PlaygroundProjection['detail']>) {
  if (kind === 'video') {
    const seconds = detail.rows.every((row) => row.unit === 'second' && row.category === 'video');
    return detail.pricingStatus === 'available' && seconds ? detail.rows : undefined;
  }
  const perImage = detail.priceGroups.every(
    ({ rates }) =>
      rates.length === 1 &&
      rates[0].unit === 'image' &&
      (rates[0].key === 'image_count' || rates[0].category === 'image'),
  );
  return perImage ? detail.rows : undefined;
}

function availableVisual(
  detail: PlaygroundProjection['detail'],
  {
    kind,
    modelId,
    text,
    reference,
  }: { kind: string; modelId: string; text: boolean; reference: boolean },
): VisualCapabilities | undefined {
  const visual = detail?.mediaGeneration;
  if (!visual || visual.modelId !== modelId || visual.kind !== kind || detail.kind !== kind)
    return undefined;
  const projected = {
    ...visual,
    text: visual.text && text,
    references: reference ? visual.references : 0,
  };
  return projected.text || projected.references > 0 ? projected : undefined;
}

export function playgroundAvailability(
  catalog: ModelCatalogResource,
  allowed: boolean,
  ready: boolean,
): PlaygroundModel['availability'] {
  if (!allowed) return 'unavailable';
  if (catalog.status === 'unavailable') return 'unknown';
  return ready ? undefined : 'unavailable';
}

export function playgroundExamples(
  model: PublishedModel,
  kind: 'image' | 'video' | 'audio',
): PlaygroundExample[] {
  return model.showcase
    .filter((example) => example.mediaType === kind)
    .map((item) => ({
      ...toExample(showcaseExample(item)),
      showcase: item,
      width: item.media ? item.assets[item.media]?.width : undefined,
      height: item.media ? item.assets[item.media]?.height : undefined,
    }));
}

function toExample(
  example: NonNullable<PublishedModel['documentation']>['examples'][number],
): PlaygroundExample {
  return {
    key: example.key,
    title: example.title,
    prompt: example.prompt,
    url: example.mediaUrl,
    poster: example.posterUrl,
    alt: example.alt,
    settings: example.settings,
    description: example.description,
    provenance: example.provenance,
  };
}

export function projectTextPlayground({
  identity,
  publication,
  catalog,
  detail,
}: PlaygroundProjection) {
  return {
    model: {
      ...identity,
      availability: playgroundAvailability(
        catalog,
        allowsOperation(publication, operations.chat),
        Boolean(detail?.kind === 'text' && detail.supportsChat),
      ),
    },
    settings: chatSettings(publication),
  };
}

export function projectAudioPlayground({
  model,
  catalog,
  detail,
  identity,
  publication,
}: PlaygroundProjection) {
  if (
    !detail?.audioCapabilities &&
    !publication.tasks.some((task) =>
      ['speech-generation', 'music-generation', 'speech-recognition'].includes(task),
    )
  )
    return null;
  const allowed = [
    operations.speech,
    operations.music,
    operations.transcribe,
    operations.translate,
  ].some((operation) => allowsOperation(publication, operation));
  const source = detail?.audioCapabilities;
  const capabilities = source
    ? {
        ...source,
        operations: source.operations.filter((operation) =>
          allowsOperation(publication, operations[operation]),
        ),
      }
    : undefined;
  return {
    model: {
      ...identity,
      availability: playgroundAvailability(
        catalog,
        allowed,
        Boolean(capabilities?.operations.length),
      ),
    },
    capabilities,
    examples: playgroundExamples(model, 'audio'),
    voices: speechVoices(publication),
  };
}
