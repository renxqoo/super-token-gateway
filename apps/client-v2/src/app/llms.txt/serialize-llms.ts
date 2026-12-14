import type { InterfaceMessages } from '../../i18n/message-contract';
import { getDocumentationHref, getDocumentationRedirect } from '../../lib/documentation';
import { getPathname } from '../../lib/navigation';
import type { PublicLink, PublicSite, PublicNavigationMenu } from '../../modules/site';
import { findAboutLink } from '../../modules/site/server';
import type { PublishedModelIndex } from '../../modules/models/server';
import { publishedBlogPostHref, type PublishedBlogPostSummary } from '../../modules/blog/server';
import { publishedMessageOrKey } from '../../i18n/message-fallback';

interface LegalEntry {
  slug: string;
  title: string;
}

export interface LlmsContent {
  site: PublicSite;
  navigationMenu: PublicNavigationMenu | null;
  messages: InterfaceMessages;
  models: PublishedModelIndex['models'];
  posts?: readonly PublishedBlogPostSummary[];
  legalLinks?: readonly LegalEntry[];
  locale: string;
  origin: string;
}

interface IndexLink {
  label: string;
  url: string;
  code?: string;
  description?: string;
}

export function serializeLlms(content: LlmsContent) {
  const { site, messages, models, locale, origin } = content;
  const seen = new Set<string>();
  const groups = groupModels(models, messages);
  const posts = content.posts ?? [];
  const legal = content.legalLinks ?? [];
  return [
    `# ${markdownText(site.brand.name)}`,
    '',
    `> ${markdownText(site.description)}`,
    '',
    ...(site.apiBaseUrl ? [`API Base URL: ${site.apiBaseUrl}`, ''] : []),
    ...section(
      publishedMessageOrKey(messages, 'site.mainNavigation.docs'),
      documentLinks(content),
      seen,
    ),
    ...section(
      publishedMessageOrKey(messages, 'catalog.publishedFilters.category'),
      groups.map(({ category, label }) => ({
        label,
        url: siteUrl(`/models?category=${category}`, locale, origin),
      })),
      seen,
    ),
    ...modelSections(groups, { messages, locale, origin, seen }),
    ...section(
      'Blog',
      posts.map((post) => ({
        label: post.title,
        url: siteUrl(publishedBlogPostHref(post.slug), locale, origin),
        description: post.summary || undefined,
      })),
      seen,
    ),
    ...section(
      'Legal',
      legal.map((link) => ({
        label: link.title,
        url: siteUrl(`/legal/${encodeURIComponent(link.slug)}`, 'en', origin),
      })),
      seen,
    ),
    ...section(site.ui.mainNavigationLabel, navigationLinks(content), seen),
  ].join('\n');
}

function modelSections(
  groups: ReturnType<typeof groupModels>,
  context: { messages: InterfaceMessages; locale: string; origin: string; seen: Set<string> },
) {
  const { messages, locale, origin, seen } = context;
  return groups.flatMap(({ label, models: entries }) =>
    section(
      `${publishedMessageOrKey(messages, 'catalog.models')}: ${label}`,
      entries.map((model) => ({
        label: model.name,
        url: siteUrl(`/models/${encodeURIComponent(model.slug)}`, locale, origin),
        code: model.modelId,
        description: model.summary,
      })),
      seen,
    ),
  );
}

function groupModels(models: PublishedModelIndex['models'], messages: InterfaceMessages) {
  const byCategory = Map.groupBy(models, (model) => model.category.key);
  return [...byCategory.keys()].flatMap((category) => {
    const entries = byCategory.get(category);
    if (!entries?.length) return [];
    const label =
      entries[0].category.name ??
      publishedMessageOrKey(messages, `catalog.publishedCategories.${category}`);
    return [{ category, label, models: entries }];
  });
}

function documentLinks({ site, messages, posts, locale, origin }: LlmsContent): IndexLink[] {
  const docs = publishedMessageOrKey(messages, 'site.mainNavigation.docs');
  const about = findAboutLink(site);
  return [
    { label: docs, url: getDocumentationHref(locale) },
    {
      label: `${docs} (llms.txt)`,
      url: new URL('/llms.txt', getDocumentationHref(locale)).href,
    },
    {
      label: `${site.brand.name} Full Reference (llms-full.txt)`,
      url: new URL('/llms-full.txt', origin).href,
    },
    {
      label: publishedMessageOrKey(messages, 'cmsModel.pricing'),
      url: siteUrl('/pricing?pricing=full#model-rates', locale, origin),
    },
    ...(about ? [{ label: about.label, url: siteUrl('/about', locale, origin) }] : []),
    ...(posts && posts.length > 0
      ? [
          { label: 'Blog', url: siteUrl('/blog', locale, origin) },
          { label: 'Blog RSS Feed', url: new URL('/blog/rss.xml', origin).href },
        ]
      : []),
    { label: 'Sitemap', url: new URL('/sitemap.xml', origin).href },
  ];
}

function navigationLinks({ navigationMenu, models, locale, origin }: LlmsContent): IndexLink[] {
  const indexableModels = new Set(
    models.map(
      ({ slug }) =>
        new URL(siteUrl(`/models/${encodeURIComponent(slug)}`, locale, origin)).pathname,
    ),
  );
  return (navigationMenu?.items ?? []).flatMap(({ link }) => {
    const url = publicLinkUrl(link, locale, origin);
    if (!url) return [];
    const target = new URL(url);
    if (
      target.origin === origin &&
      /^\/(?:[^/]+\/)?models\/[^/]+\/?$/.test(target.pathname) &&
      !indexableModels.has(target.pathname.replace(/\/$/, ''))
    )
      return [];
    return [{ label: link.label, url }];
  });
}

function section(title: string, links: IndexLink[], seen: Set<string>) {
  const entries = links.flatMap(({ label, url, code, description }) => {
    if (seen.has(url)) return [];
    seen.add(url);
    const codePart = code ? ` (\`${code.replaceAll('`', '')}\`)` : '';
    const descPart = description === undefined ? '' : `: ${markdownText(description)}`;
    return [`- [${markdownText(label)}](<${url}>)${codePart}${descPart}`];
  });
  return entries.length > 0 ? [`## ${markdownText(title)}`, '', ...entries, ''] : [];
}

function publicLinkUrl(link: PublicLink, locale: string, origin: string) {
  if (link.kind === 'action') return null;
  if (link.kind === 'external') return new URL(link.url).href;
  const documentation = getDocumentationRedirect(link.path, locale);
  if (documentation) return documentation;
  if (!/^\/(?:$|[?#]|(?:models|pricing|blog|about|legal|create)(?:[/?#]|$))/.test(link.path))
    return null;
  const url = new URL(siteUrl(link.path, locale, origin));
  if (link.anchor !== undefined) url.hash = link.anchor;
  return url.href;
}

function siteUrl(path: string, locale: string, origin: string) {
  return new URL(getPathname({ locale, href: path }), origin).href;
}

function markdownText(value: string) {
  return value
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[\\`*_[\]<>#!]/g, '\\$&');
}
