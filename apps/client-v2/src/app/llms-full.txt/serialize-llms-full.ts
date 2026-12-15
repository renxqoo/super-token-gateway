import { richTextToPlainText } from '../../components/content';
import type { InterfaceMessages } from '../../i18n/message-contract';
import { publishedMessageOrKey } from '../../i18n/message-fallback';
import { getDocumentationHref } from '../../lib/documentation';
import { getPathname } from '../../lib/navigation';
import { publishedBlogPostHref, type PublishedBlogPostSummary } from '../../modules/blog/server';
import type { PublicHome } from '../../modules/home';
import type { PublishedModelIndex } from '../../modules/models/server';
import type { PublicSite } from '../../modules/site';

interface LegalEntry {
  slug: string;
  title: string;
}

export interface LlmsFullContent {
  site: PublicSite;
  home: PublicHome | null;
  messages: InterfaceMessages;
  models: PublishedModelIndex['models'];
  posts: readonly PublishedBlogPostSummary[];
  legalLinks: readonly LegalEntry[];
  locale: string;
  origin: string;
}

export function serializeLlmsFull(content: LlmsFullContent): string {
  const { site, home, posts, legalLinks, locale, origin } = content;
  const sections = [
    ...headerSection(site, locale, origin),
    ...(home ? quickstartSection(home) : []),
    ...modelsSection(content),
    ...(home ? faqSection(home) : []),
    ...blogSection(posts, locale, origin),
    ...legalSection(legalLinks, origin),
  ];
  return `${sections.join('\n')}\n`;
}

function headerSection(site: PublicSite, locale: string, origin: string) {
  const lines = [
    `# ${clean(site.brand.name)}`,
    '',
    `> ${clean(site.description)}`,
    '',
    `- Website: ${siteUrl('/', locale, origin)}`,
    ...(site.brand.tagline ? [`- Tagline: ${clean(site.brand.tagline)}`] : []),
    ...(site.apiBaseUrl ? [`- API Base URL: ${site.apiBaseUrl}`] : []),
    `- Documentation: ${getDocumentationHref(locale)}`,
    `- Pricing Directory: ${siteUrl('/pricing', locale, origin)}`,
    `- Models Catalog: ${siteUrl('/models', locale, origin)}`,
    `- Concise Index: ${new URL('/llms.txt', origin).href}`,
    `- Sitemap: ${new URL('/sitemap.xml', origin).href}`,
    '',
  ];
  return lines;
}

function quickstartSection(home: PublicHome) {
  const steps = home.walkthrough.steps.filter((step) => step.title.trim().length > 0);
  if (steps.length === 0) return [];
  return [
    `## ${clean(home.walkthrough.title)}`,
    '',
    ...(home.apiExamples.description ? [clean(home.apiExamples.description), ''] : []),
    ...steps.map((step, index) => {
      const desc = step.body ? ` — ${clean(step.body)}` : '';
      return `${index + 1}. **${clean(step.title)}**${desc}`;
    }),
    '',
  ];
}

function modelsSection({ models, messages, locale, origin }: LlmsFullContent) {
  if (models.length === 0) return [];
  const byCategory = Map.groupBy(models, (model) => model.category.key);
  const lines = [`## Models (${models.length})`, ''];
  for (const [category, entries] of byCategory) {
    if (entries.length === 0) continue;
    const label =
      entries[0].category.name ??
      publishedMessageOrKey(messages, `catalog.publishedCategories.${category}`);
    lines.push(`### ${clean(label)}`, '');
    for (const model of entries) {
      const url = siteUrl(`/models/${encodeURIComponent(model.slug)}`, locale, origin);
      const id = model.modelId.replaceAll('`', '');
      lines.push(`- [${clean(model.name)}](<${url}>) (\`${id}\`): ${clean(model.summary)}`);
    }
    lines.push('');
  }
  return lines;
}

function faqSection(home: PublicHome) {
  const entries = home.faq.items.flatMap((item) => {
    const question = clean(item.question);
    const answer = richTextToPlainText(item.answer);
    return question && answer ? [{ question, answer }] : [];
  });
  if (entries.length === 0) return [];
  return [
    `## ${clean(home.faq.title)}`,
    '',
    ...entries.flatMap((entry) => [`### ${entry.question}`, '', entry.answer, '']),
  ];
}

function blogSection(posts: readonly PublishedBlogPostSummary[], locale: string, origin: string) {
  if (posts.length === 0) return [];
  return [
    '## Latest Articles',
    '',
    ...posts.map((post) => {
      const url = siteUrl(publishedBlogPostHref(post.slug), locale, origin);
      const summary = post.summary ? `: ${clean(post.summary)}` : '';
      return `- [${clean(post.title)}](<${url}>)${summary}`;
    }),
    '',
  ];
}

function legalSection(legalLinks: readonly LegalEntry[], origin: string) {
  if (legalLinks.length === 0) return [];
  return [
    '## Legal & Policies',
    '',
    ...legalLinks.map(
      (link) =>
        `- [${clean(link.title)}](<${siteUrl(`/legal/${encodeURIComponent(link.slug)}`, 'en', origin)}>)`,
    ),
    '',
  ];
}

function siteUrl(path: string, locale: string, origin: string) {
  return new URL(getPathname({ locale, href: path }), origin).href;
}

function clean(value: string) {
  return value.trim().replace(/\s+/g, ' ');
}
