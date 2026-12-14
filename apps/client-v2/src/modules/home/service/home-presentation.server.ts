import 'server-only';
import { parseBlogPostSummary } from '../../blog/server';
import { isContentId } from '../../../lib/content/content-id';
import {
  contentRecord as record,
  contentId as id,
  contentText as text,
  contentList as list,
  contentStrings,
  invalidContent as invalid,
  uniqueContent,
  parsePublicAsset,
  parsePublicLink,
} from '../../site/server';
export function heading(value: unknown) {
  return contentStrings(value, ['title', 'description']);
}

export function fields(value: unknown, allowed: string[]) {
  const source = record(value);
  if (Object.keys(source).some((key) => !allowed.includes(key))) invalid();
  return source;
}
export function placement(source: Record<string, unknown>) {
  const { hidden, sortOrder } = source;
  if (hidden != null && typeof hidden !== 'boolean') invalid();
  if (
    sortOrder != null &&
    (typeof sortOrder !== 'number' ||
      !Number.isFinite(sortOrder) ||
      sortOrder < 0 ||
      sortOrder > 999)
  )
    invalid();
  return { ...(hidden != null && { hidden }), ...(sortOrder != null && { sortOrder }) };
}
export function optionalActions(source: Record<string, unknown>) {
  return {
    ...(source.primaryLink != null && { primaryLink: parsePublicLink(source.primaryLink) }),
    ...(source.secondaryLink != null && { secondaryLink: parsePublicLink(source.secondaryLink) }),
  };
}
export function section(value: unknown) {
  const source = fields(value, ['title', 'items', 'hidden', 'sortOrder']);
  const items = uniqueContent(
    list(
      source.items,
      (entry) => {
        const item = record(entry);
        return {
          id: id(item.id),
          ...heading(item),
          ...(item.illustration != null && { illustration: parsePublicAsset(item.illustration) }),
        };
      },
      3,
    ),
    (row) => row.id,
  );
  if (items.length !== 3) invalid();
  return { ...placement(source), title: text(source.title), items };
}
export function visual(value: unknown, poster: unknown, preview = false) {
  if (value == null) return null;
  const asset = record(value);
  if (asset.mimeType === 'video/mp4') {
    const url = text(asset.url);
    const prefix = '/api/content-preview/media/';
    const privateMedia = preview && url.startsWith(prefix) && isContentId(url.slice(prefix.length));
    if (!privateMedia && !/^https?:\/\//u.test(url)) invalid();
    return { url, video: true, poster: parsePublicAsset(poster).url };
  }
  return { url: parsePublicAsset(asset).url, video: false };
}

export function groupModels(value: unknown, max: number) {
  return uniqueContent(
    list(value, (item) => id(item), max),
    (item) => item,
  );
}

function exploreSection(value: unknown) {
  if (value == null) return {};
  const source = fields(value, ['title', 'items', 'hidden', 'sortOrder']);
  const items = uniqueContent(
    list(
      source.items,
      (entry) => {
        const item = record(entry);
        return { id: id(item.id), ...heading(item), link: parsePublicLink(item.link) };
      },
      4,
    ),
    (item) => item.id,
  );
  if (items.length !== 4) invalid();
  return { explore: { ...placement(source), title: text(source.title), items } };
}

export function recommendations(source: Record<string, unknown>) {
  const pricing = record(source.pricing);
  const news = record(source.news);
  return {
    ...exploreSection(source.explore),
    pricing: {
      ...heading(pricing),
      ...placement(pricing),
      models: groupModels(pricing.models ?? [], 6),
      ...(pricing.pricingLink != null && { pricingLink: parsePublicLink(pricing.pricingLink) }),
    },
    news: {
      ...heading(news),
      ...placement(news),
      articles: uniqueContent(
        list(news.articles ?? [], (entry) => parseBlogPostSummary(entry), 4),
        (post) => post.id,
      ),
      ...(news.moreLink != null && { moreLink: parsePublicLink(news.moreLink) }),
    },
  };
}
