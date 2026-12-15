import 'server-only';
import { isContentId } from '../../../../lib/content/content-id';
import { parsePublicRichText } from '../../../../components/content';
import { richTextMediaBindings, richTextRelationBindings } from '../../../../lib/content/server';
import type { PublishedModel, PublishedModelSource } from '../../published-model-contract';
import { parseModelShowcase } from './parse-model-showcase.server';
import { parseRequestExamples } from '../../integration/integration-contract';
import { parseModelCard, parseModelImage } from './parse-model-card.server';
import { parseModelDocumentation } from './parse-model-documentation.server';
import { parseModelTranslations } from './parse-model-translations.server';
import {
  canonicalPath,
  flag,
  invalidModel,
  list,
  nullableLink,
  nullableText,
  nullableTime,
  record,
  text,
} from './model-values.server';

export function parsePublishedModel(
  value: unknown,
  { locale, slug, preview = false }: { locale: string; slug: string; preview?: boolean },
): PublishedModel {
  const source = record(value);
  const card = parseModelCard(source, preview, true);
  checkLocale(source, { locale, slug, cardSlug: card.slug });
  const seo = record(source.seo);
  const allowIndex = flag(seo.allowIndex);
  const canonical = canonicalPath(seo.canonicalPath, locale, slug);
  const model: PublishedModel = {
    ...card,
    ...parseExamplesAndSpecs(source),
    documentation: null,
    showcase: parseModelShowcase(source.showcase, record(source.media), preview),
    comparisonRows: parseComparisonRows(source),
    ...modelMetadata(source),
    ...modelBody(source, preview),
    seo: {
      primaryKeywords: list(seo.primaryKeywords ?? [], (item) => text(item, 160).trim(), 32),
      relatedKeywords: list(seo.relatedKeywords ?? [], (item) => text(item, 160).trim(), 32),
      title: text(seo.title, 256),
      description: text(seo.description, 2000),
      allowIndex,
      canonicalPath: canonical,
      image: parseModelImage(seo.image ?? null, preview),
    },
    translations: parseModelTranslations(
      source.translations,
      {
        locale,
        slug,
        canonicalPath: canonical,
        allowIndex,
        contentUpdatedAt: card.contentUpdatedAt,
      },
      preview,
    ),
  };
  model.documentation = parseModelDocumentation(source.parameterReference, {
    model,
    locale,
    source,
    preview,
  });
  return model;
}

function parseSource(value: unknown): PublishedModelSource {
  const source = record(value);
  return {
    id: text(source.id),
    title: text(source.title),
    url: nullableLink(source.url ?? null),
    kind: nullableText(source.kind ?? null),
    accessedAt: nullableTime(source.accessedAt ?? null),
    supports: list(source.supports ?? [], (entry) => text(entry)),
  };
}

function versionKind(value: unknown): PublishedModel['versionKind'] {
  if (value === null || value === 'rolling' || value === 'snapshot') return value;
  return invalidModel();
}

function modelMetadata(source: Record<string, unknown>) {
  return {
    family: nullableText(source.family),
    version: nullableText(source.version),
    versionKind: versionKind(source.versionKind),
    releaseDate: nullableTime(source.releaseDate),
    officialUrl: nullableLink(source.officialUrl),
  };
}
function landingUrl(value: unknown) {
  if (value == null || value === '') return null;
  const url = nullableLink(value);
  return url && /^https:\/\//i.test(url) ? url : invalidModel();
}
function landingAction(value: unknown) {
  if (value == null) return null;
  const action = record(value);
  if (Object.keys(action).some((name) => name !== 'url' && name !== 'label')) invalidModel();
  const url = landingUrl(action.url);
  if (!url && (action.label == null || action.label === '')) return null;
  return { label: text(action.label, 80), url };
}

function modelBody(source: Record<string, unknown>, preview: boolean) {
  const content = record(source.content);
  checkContentFields(content);
  const media = richTextMediaBindings(source.media, preview);
  const relations = richTextRelationBindings(source.relations);
  function rich(body: unknown) {
    try {
      return parsePublicRichText(body ?? null, { media, relations });
    } catch {
      return invalidModel();
    }
  }
  return {
    richTextVersion: 'cms-rich-text.v1' as const,
    integrationGuide: rich(source.integrationGuide),
    overview: rich(content.overview),
    strengths: rich(content.strengths),
    limitations: rich(content.limitations),
    heroIntro: nullableText(content.heroIntro ?? null),
    playgroundIntro: nullableText(content.playgroundIntro ?? null),
    documentationUrl: landingUrl(content.documentationUrl),
    closingTitle: content.closingTitle === '' ? null : nullableText(content.closingTitle ?? null),
    closingText: content.closingText === '' ? null : nullableText(content.closingText ?? null),
    primaryCta: landingAction(content.primaryCta),
    secondaryCta: landingAction(content.secondaryCta),
    ...editorialCards(content),
    benchmarks: rich(content.benchmarks),
    ...evidence(content),
    selectionAdvice: rich(content.selectionAdvice),
    faq: list(content.faq ?? [], parseFaq),
    sources: { facts: list(content.sources ?? [], parseSource), translation: [] },
  };
}
function parseFaq(value: unknown) {
  const faq = record(value);
  return {
    question: text(faq.question),
    answer: text(faq.answer),
    sourceUrl: nullableLink(faq.sourceUrl ?? null),
  };
}

function parseComparisonRows(source: Record<string, unknown>) {
  const presentation = record(source.presentation);
  if (
    Object.keys(presentation).some((key) => key !== 'sortOrder' && key !== 'comparisonRows') ||
    typeof presentation.sortOrder !== 'number' ||
    !Number.isSafeInteger(presentation.sortOrder) ||
    presentation.sortOrder < 0
  )
    invalidModel();
  const labels = new Set<string>();
  return list(
    presentation.comparisonRows ?? [],
    (item) => {
      const dimension = record(item);
      const label = text(dimension.label, 100).trim();
      if (labels.has(label.toLowerCase())) invalidModel();
      labels.add(label.toLowerCase());
      const ids = new Set<string>();
      const alternatives = list(
        dimension.alternatives,
        (entry) => {
          const cell = record(entry);
          const { documentId } = cell;
          if (!isContentId(documentId) || ids.has(documentId) || documentId === source.id)
            invalidModel();
          ids.add(documentId);
          return { documentId, value: text(cell.value, 512) };
        },
        2,
      );
      return { label, currentValue: text(dimension.currentValue, 512), alternatives };
    },
    20,
  );
}

function checkLocale(
  source: Record<string, unknown>,
  { locale, slug, cardSlug }: { locale: string; slug: string; cardSlug: string },
) {
  if (
    cardSlug !== slug ||
    !Array.isArray(source.contentLocales) ||
    !source.contentLocales.includes(locale)
  )
    invalidModel();
}

function checkContentFields(content: Record<string, unknown>) {
  if (
    Object.keys(content).some(
      (key) =>
        ![
          'heroIntro',
          'playgroundIntro',
          'documentationUrl',
          'closingTitle',
          'closingText',
          'primaryCta',
          'secondaryCta',
          'overview',
          'strengths',
          'limitations',
          'useCases',
          'selectionAdvice',
          'faq',
          'sources',
          'highlights',
          'benchmarks',
          'pricingNotes',
          'platformBenefits',
        ].includes(key),
    )
  )
    invalidModel();
}

function editorialCards(content: Record<string, unknown>) {
  return {
    useCases: list(content.useCases ?? [], (entry) => {
      const row = record(entry);
      return {
        title: text(row.title),
        audience: text(row.audience),
        task: text(row.task),
        input: text(row.input),
        result: text(row.result),
        showcaseId: nullableText(row.showcaseId ?? null),
      };
    }),
    highlights: list(
      content.highlights ?? [],
      (entry) => {
        const row = record(entry);
        return {
          title: text(row.title),
          description: text(row.description),
          sourceId: nullableText(row.sourceId === '' ? null : (row.sourceId ?? null)),
          showcaseId: nullableText(row.showcaseId ?? null),
        };
      },
      5,
    ),
  };
}

function evidence(content: Record<string, unknown>) {
  return {
    pricingNotes: list(content.pricingNotes ?? [], (entry) => {
      const row = record(entry);
      return { body: text(row.body), sourceId: text(row.sourceId) };
    }),
    platformBenefits: list(content.platformBenefits ?? [], record, 3).flatMap((row) => {
      if (row.title == null || (typeof row.title === 'string' && !row.title.trim())) return [];
      const description =
        typeof row.description === 'string' ? row.description.trim() : row.description;
      return [
        {
          id: nullableText(row.id ?? null),
          title: text(row.title, 256).trim(),
          description: description == null || description === '' ? null : text(description, 4000),
        },
      ];
    }),
  };
}

function parseExamplesAndSpecs(source: Record<string, unknown>) {
  let requestExamples;
  try {
    requestExamples = parseRequestExamples(source.requestExamples);
  } catch {
    return invalidModel();
  }
  return {
    requestExamples,
    specificationRows: list(
      source.specificationRows,
      (item) => {
        const row = record(item);
        return { label: text(row.label, 100), value: text(row.value, 512) };
      },
      30,
    ),
  };
}
