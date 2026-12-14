import 'server-only';
import {
  groupModels,
  recommendations,
  heading,
  fields,
  placement,
  optionalActions,
  section,
  visual,
} from './home-presentation.server';
import { isContentTimestamp } from '../../../lib/content/content-timestamp';
import { parseContentEnvelope } from '../../../lib/content/content-envelope';
import { readContentResponse } from '../../../lib/content/content-http.server';
import { ContentReadError } from '../../../lib/content/server';
import { validPreviewGrant } from '../../model-content';
import { cache } from 'react';
import {
  parseContentRecord,
  materializeContentMedia,
  richTextMediaBindings,
  richTextRelationBindings,
} from '../../../lib/content/server';
import { parsePublicRichText } from '../../../components/content';
import { parsePublishedModelCard } from '../../models/server';
import type { PublicHome, PublishedHomeContent } from '../published-home-contract';
import {
  contentRecord as record,
  contentText as text,
  contentList as list,
  contentId as id,
  contentLocale as localeCode,
  contentChoice as choice,
  invalidContent as invalid,
  uniqueContent,
  parsePublicAsset,
  parsePublicLink,
  parsePublicSeo,
  parsePageTranslations,
} from '../../site/server';
import { stepActions } from '../published-home-contract';
import { homeMedia } from '../home-showcase-contract';
import { readHomePublication } from './read-home-publication.server';

interface HomeContext extends Pick<
  NonNullable<Parameters<typeof parsePublicRichText>[1]>,
  'media' | 'relations'
> {
  locale: string;
  preview?: boolean;
}

function optionalText(value: unknown) {
  return value == null || value === '' ? undefined : text(value);
}

function links(value: unknown) {
  const source = record(value);
  return {
    ...heading(source),
    primaryLink: parsePublicLink(source.primaryLink),
    secondaryLink: parsePublicLink(source.secondaryLink),
  };
}
const starterGroupLimit = 8;
const providerGroupLimit = 6;
const providerModelLimit = 3;
const homeCardLimit =
  homeMedia.length * starterGroupLimit +
  providerGroupLimit * providerModelLimit +
  homeMedia.length +
  6;

export function parsePublishedHome(value: unknown, context: HomeContext): PublicHome {
  const source = homeFields(value);
  const { locale } = context;
  if (source.locale !== locale) invalid();
  const contentUpdatedAt =
    source.contentUpdatedAt === null ? null : text(source.contentUpdatedAt, 64);
  const seo = parsePublicSeo(source.seo, `/${locale}`);
  const hero = record(source.hero),
    discovery = record(source.discovery),
    walkthrough = record(source.walkthrough),
    faq = record(source.faq);

  const { groups, steps } = parseSelections(discovery, walkthrough);
  const accent = optionalText(hero.accent);
  if (accent && !text(hero.title).endsWith(accent)) invalid();
  const background = visual(hero.background, hero.poster, context.preview);
  return {
    locale,
    revision: text(source.revision),
    contentUpdatedAt,
    seo,
    translations: context.preview
      ? []
      : parsePageTranslations(source.translations, {
          locale,
          canonicalPath: seo.canonicalPath,
          allowIndex: seo.allowIndex,
          contentUpdatedAt,
        }),
    hero: { ...links(hero), ...(accent && { accent }), ...(background && { background }) },
    discovery: {
      ...heading(discovery),
      ...placement(discovery),
      groups,
      allModelsLink: parsePublicLink(discovery.allModelsLink),
    },
    ...marketingSections(source),
    walkthrough: {
      ...placement(walkthrough),
      title: text(walkthrough.title),
      docsLabel: text(walkthrough.docsLabel),
      steps,
    },
    ...apiItems(record(source.apiExamples)),
    ...recommendations(source),
    closing: { ...links(source.closing), ...placement(record(source.closing)) },
    ...faqItems(faq, context),
  };
}
export const getPublishedHome = cache(async (locale: string): Promise<PublishedHomeContent> => {
  localeCode(locale);
  return parseHomePage(await readHomePublication(locale), locale);
});
function parseHomePage(
  { data, revision }: Awaited<ReturnType<typeof readHomePublication>>,
  locale: string,
  preview = false,
): PublishedHomeContent {
  fields(data, ['home', 'cards', 'providers', 'modelTotal']);
  const cards = uniqueContent(
    list(data.cards, parsePublishedModelCard, homeCardLimit),
    (card) => card.id,
  );
  const providers = readProviders(data.providers);
  const { modelTotal } = data;
  if (
    typeof modelTotal !== 'number' ||
    !Number.isSafeInteger(modelTotal) ||
    modelTotal < cards.length
  )
    invalid();
  if (data.home === null) {
    if (cards.length > 0 || providers.length > 0) invalid();
    return { home: null, cards, providers, modelTotal };
  }
  const row = parseContentRecord(data.home);
  const home = parsePublishedHome(
    {
      ...record(materializeContentMedia(row.data, row.media, { preview })),
      locale,
      revision,
      contentUpdatedAt: row.updatedAt,
      seo: row.seo,
      translations: row.translations,
    },
    {
      locale,
      preview,
      media: richTextMediaBindings(row.media, preview),
      relations: richTextRelationBindings(row.relations),
    },
  );
  validateSelected({ home, cards, providers });
  return { home, cards, providers, modelTotal };
}

function validateSelected({
  home,
  cards,
  providers,
}: Pick<PublishedHomeContent, 'cards' | 'providers'> & { home: PublicHome }) {
  const byId = new Map(cards.map((card) => [card.id, card]));
  for (const group of home.discovery.groups)
    if (group.models.some((key) => byId.get(key)?.modelKind !== group.kind)) invalid();
  for (const group of home.providers?.groups ?? [])
    if (
      !providers.some((item) => item.id === group.developer) ||
      group.models.some((key) => byId.get(key)?.developerId !== group.developer)
    )
      invalid();
  if (home.pricing.models.some((key) => !byId.has(key))) invalid();
  for (const item of home.apiExamples.items) {
    const card = byId.get(item.model);
    if (!card || card.modelKind !== item.kind) invalid();
  }
}

export async function readHomePreview(locale: string, grant: string, signal?: AbortSignal) {
  localeCode(locale);
  if (!validPreviewGrant(grant)) throw new ContentReadError('rejected');
  const { value, expiresAt } = await readContentResponse(
    '/v1/preview/home',
    { locale },
    { grant, signal },
  );
  if (!isContentTimestamp(expiresAt)) throw new ContentReadError('invalid-response');
  const maxAge = Math.floor((Date.parse(expiresAt) - Date.now()) / 1000);
  if (maxAge <= 0 || maxAge > 600) throw new ContentReadError('rejected');
  const page = parseHomePage(parseContentEnvelope(value, locale), locale, true);
  if (!page.home) throw new ContentReadError('not-found');
  return { page, maxAge };
}

function homeFields(value: unknown) {
  const source = fields(value, [
    'locale',
    'revision',
    'contentUpdatedAt',
    'seo',
    'translations',
    'hero',
    'discovery',
    'unifiedApi',
    'benefits',
    'providers',
    'walkthrough',
    'apiExamples',
    'pricing',
    'news',
    'explore',
    'faq',
    'closing',
  ]);
  return source;
}

function parseSelections(discovery: Record<string, unknown>, walkthrough: Record<string, unknown>) {
  const groups = uniqueContent(
    list(
      discovery.groups,
      (entry) => {
        const group = record(entry);
        return {
          kind: choice(group.kind, homeMedia),
          models: groupModels(group.models, starterGroupLimit),
        };
      },
      4,
    ),
    (group) => group.kind,
  );
  const steps = uniqueContent(
    list(
      walkthrough.steps,
      (entry) => {
        const row = record(entry);
        return {
          id: id(row.id),
          action: choice(row.action, stepActions),
          title: text(row.title),
          body: text(row.body),
          alt: text(row.alt),
          screenshot: parsePublicAsset(row.screenshot),
          ...(row.darkScreenshot != null && {
            darkScreenshot: parsePublicAsset(row.darkScreenshot),
          }),
        };
      },
      5,
    ),
    (step) => step.id,
  );
  if (
    steps.length !== 5 ||
    steps.some((step, index) => step.action !== stepActions[index]) ||
    groups.length !== 4
  )
    invalid();
  return { groups, steps };
}

function providerGroups(providers: Record<string, unknown> | null) {
  return {
    ...(providers && {
      providers: {
        title: text(providers.title),
        ...placement(providers),
        ...(providers.allModelsLink != null && {
          allModelsLink: parsePublicLink(providers.allModelsLink),
        }),
        ...(providers.artwork != null && { artwork: parsePublicAsset(providers.artwork) }),
        groups: uniqueContent(
          list(
            providers.groups,
            (entry) => {
              const row = record(entry);
              return {
                developer: id(row.developer),
                ...optionalActions(row),
                models: groupModels(row.models, providerModelLimit),
              };
            },
            providerGroupLimit,
          ),
          (row) => row.developer,
        ),
      },
    }),
  };
}

function apiItems(api: Record<string, unknown>) {
  return {
    apiExamples: {
      ...heading(api),
      ...placement(api),
      ...optionalActions(api),
      languageIntro: text(api.languageIntro),
      items: uniqueContent(
        list(
          api.items,
          (entry) => {
            const row = record(entry);
            return { kind: choice(row.kind, homeMedia), model: id(row.model) };
          },
          4,
        ),
        (item) => item.kind,
      ),
    },
  };
}

function faqItems(faq: Record<string, unknown>, context: HomeContext) {
  return {
    faq: {
      ...placement(faq),
      title: text(faq.title),
      items: uniqueContent(
        list(faq.items, (entry) => {
          const row = record(entry);
          const answer = parsePublicRichText(row.answer, context);
          if (!answer) return invalid();
          return { id: id(row.id), question: text(row.question), answer };
        }),
        (row) => row.id,
      ),
    },
  };
}

function readProviders(entries: unknown) {
  const providers = uniqueContent(
    list(
      entries,
      (entry) => {
        const row = record(entry);
        return {
          id: id(row.id),
          title: text(row.title),
          summary: optionalText(row.summary) ?? null,
          logo:
            row.logo == null
              ? null
              : parsePublicAsset({ ...record(row.logo), decorative: record(row.logo).alt === '' }),
        };
      },
      providerGroupLimit,
    ),
    (row) => row.id,
  );
  return providers;
}

function marketingSections(source: Record<string, unknown>) {
  const providers = source.providers == null ? null : record(source.providers);
  return {
    ...providerGroups(providers),
    unifiedApi: section(source.unifiedApi),
    benefits: section(source.benefits),
  };
}
