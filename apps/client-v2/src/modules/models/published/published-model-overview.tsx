import type { ReactNode } from 'react';
import { FileText } from 'lucide-react';
import { getTranslations } from 'next-intl/server';
import { ContentRichText } from '../../../components/content';
import { visibleModelRichText } from './model-rich-text';
import { FaqItem, FaqList } from '../../../components/ui/faq';
import { localizedPath } from '../../../lib/localized-path';
import { cn } from '../../../lib/cn';
import type {
  PublishedModel,
  PublishedModelCard,
  PublishedModelKind,
  PublishedModelSource,
} from '../published-model-contract';

type Translator = Awaited<ReturnType<typeof getTranslations>>;

const RELATED_GRADIENTS = [
  'bg-gradient-to-br from-obsidian via-[#311c00] to-tertiary-container',
  'bg-gradient-to-br from-obsidian via-[#004463] to-secondary-fixed-dim',
  'bg-gradient-to-br from-obsidian via-[#1e293b] to-brand-secondary',
] as const;

const AUDIO_GRADIENTS = [
  'bg-gradient-to-br from-brand-secondary to-obsidian',
  'bg-gradient-to-br from-tertiary to-obsidian',
  'bg-gradient-to-br from-brand-secondary-dim to-tertiary-dim',
] as const;

export async function renderPublishedModelFaq({
  model,
  locale,
  kind = 'text',
}: {
  model: PublishedModel;
  locale: string;
  kind?: PublishedModelKind;
}) {
  const entries = model.faq.filter((item) => item.question.trim() && item.answer.trim());
  if (entries.length === 0) return null;
  const t = await getTranslations({ locale, namespace: 'modelSections' });
  const list = (
    <FaqList>
      {entries.map((item, index) => (
        <FaqItem key={index} index={index} question={item.question} defaultOpen={index === 0}>
          <p className="whitespace-pre-wrap">{item.answer}</p>
          {item.sourceUrl && (
            <a
              href={item.sourceUrl}
              rel="noopener noreferrer"
              className="mt-2 inline-block text-brand-secondary underline underline-offset-4"
            >
              {item.question}
            </a>
          )}
        </FaqItem>
      ))}
    </FaqList>
  );

  if (kind === 'image') {
    return (
      <section
        id="faq"
        aria-label={t('faqTitle')}
        className="mx-auto max-w-[1240px] scroll-mt-14 px-6 pt-20"
      >
        <div className="grid grid-cols-1 items-start gap-10 lg:grid-cols-12">
          <div className="lg:col-span-4">
            <p className="font-mono-tabular mb-2 text-xs font-semibold tracking-wider text-brand-secondary uppercase">
              FAQ
            </p>
            <h2 className="font-heading text-3xl font-extrabold tracking-tight text-foreground">
              {t('faqTitle')}
            </h2>
          </div>
          <div className="lg:col-span-8">{list}</div>
        </div>
      </section>
    );
  }

  return (
    <section
      id="faq"
      aria-label={t('faqTitle')}
      className={cn('mx-auto max-w-[1240px] scroll-mt-14 px-6 pt-20', kind === 'text' && 'pt-24')}
    >
      <div className="mb-8 flex flex-col justify-between gap-4 md:flex-row md:items-end">
        <div>
          {kind === 'video' && (
            <p className="font-mono-tabular mb-2 text-xs font-semibold tracking-wider text-brand-secondary uppercase">
              FAQ
            </p>
          )}
          <h2 className="font-heading text-3xl font-extrabold tracking-tight text-foreground">
            {t('faqTitle')}
          </h2>
        </div>
      </div>
      {list}
    </section>
  );
}

export async function renderPublishedModelNotices({
  model,
  locale,
  formattingLocale,
}: {
  model: PublishedModel;
  locale: string;
  formattingLocale: string;
}) {
  const limitations = visibleModelRichText(model.limitations);
  if (!limitations && model.sources.facts.length === 0) return null;
  const t = await getTranslations({ locale, namespace: 'modelDetail' });
  const dateFormat = new Intl.DateTimeFormat(formattingLocale, {
    dateStyle: 'medium',
    timeZone: 'UTC',
  });
  return (
    <div className="mt-12 grid gap-6">
      {limitations && (
        <Section
          title={t('overview.limitations')}
          titleClassName="text-sm font-bold text-foreground"
          className="rounded-[22px] bg-card p-6 ambient-card"
        >
          <ContentRichText content={limitations} />
        </Section>
      )}
      {model.sources.facts.length > 0 && (
        <Section
          title={t('overview.sources')}
          titleClassName="font-heading text-lg font-bold tracking-tight wrap-anywhere text-foreground"
          className="min-w-0 rounded-[22px] bg-card px-4 pt-5 pb-2 ambient-card sm:px-6 sm:pt-6 sm:pb-3"
        >
          <Sources sources={model.sources.facts} dateFormat={dateFormat} />
        </Section>
      )}
    </div>
  );
}

function Section({
  title,
  children,
  className,
  titleClassName = 'font-heading text-xl font-bold tracking-tight text-foreground',
}: {
  title: string;
  children: ReactNode;
  className?: string;
  titleClassName?: string;
}) {
  return (
    <section className={className}>
      <h2 className={titleClassName}>{title}</h2>
      <div className="mt-4 text-sm leading-7 text-on-surface-variant">{children}</div>
    </section>
  );
}

function Sources({
  sources,
  dateFormat,
}: {
  sources: PublishedModelSource[];
  dateFormat: Intl.DateTimeFormat;
}) {
  return (
    <ul className="grid grid-cols-1 gap-x-12 lg:grid-cols-2">
      {sources.map((source, index) => (
        <li
          key={index}
          className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-3 gap-y-1 border-t border-divider py-3 only:col-span-full sm:grid-cols-[auto_minmax(0,1fr)_auto]"
        >
          <FileText aria-hidden="true" className="mt-0.5 size-4 text-brand-secondary" />
          <span className="text-sm leading-5 font-medium wrap-anywhere text-on-surface">
            <bdi>{source.title}</bdi>
          </span>
          {source.accessedAt && (
            <time
              dateTime={source.accessedAt}
              className="col-start-2 text-xs text-on-surface-variant tabular-nums sm:col-start-3 sm:leading-5"
            >
              {dateFormat.format(new Date(source.accessedAt))}
            </time>
          )}
        </li>
      ))}
    </ul>
  );
}

export function RelatedModels({
  related,
  locale,
  kind = 'text',
  title,
  errors,
}: {
  related: (PublishedModelCard & { reason: string })[] | null;
  locale: string;
  kind?: PublishedModelKind;
  title: string;
  errors: Translator;
}) {
  if (related?.length === 0) return null;
  const isVisualMedia = kind === 'image' || kind === 'video';
  const gradients = kind === 'audio' ? AUDIO_GRADIENTS : RELATED_GRADIENTS;

  return (
    <section className={kind === 'text' ? 'pt-24' : 'pt-20'} aria-labelledby="related-models-title">
      <h2
        id="related-models-title"
        className="font-heading text-3xl font-extrabold tracking-tight text-foreground"
      >
        {title}
      </h2>
      <div className="mt-8 grid gap-6 md:grid-cols-3">
        {related === null ? (
          <p role="status" className="text-sm text-on-surface-variant">
            {errors('network')}
          </p>
        ) : (
          related.slice(0, 3).map((entry, idx) => (
            <a
              key={entry.id}
              href={localizedPath(locale, `/models/${entry.slug}`)}
              className="group flex min-w-0 flex-col overflow-hidden rounded-3xl bg-card ambient-shadow transition-all duration-200 hover:-translate-y-1 hover:shadow-card"
            >
              {isVisualMedia ? (
                <>
                  <div
                    className={cn(
                      'relative overflow-hidden bg-surface-low',
                      kind === 'video' ? 'h-44' : 'aspect-[16/9]',
                      !entry.cover?.url && gradients[idx % gradients.length],
                    )}
                  >
                    {entry.cover?.url ? (
                      <img
                        src={entry.cover.url}
                        alt={entry.cover.alt || entry.name}
                        loading="lazy"
                        className="size-full object-cover transition-transform duration-500 group-hover:scale-105"
                      />
                    ) : (
                      <div className="flex size-full items-end p-5">
                        <span className="font-mono-tabular rounded-full bg-obsidian/45 px-3 py-1 text-xs text-white/90 backdrop-blur-md">
                          {entry.developer}
                        </span>
                      </div>
                    )}
                  </div>
                  <div className="flex flex-1 items-center justify-between gap-4 p-6">
                    <div className="min-w-0">
                      <h3 className="truncate font-heading text-base font-bold text-foreground">
                        {entry.name}
                      </h3>
                      <p className="font-mono-tabular mt-1 truncate text-xs text-on-surface-variant">
                        {entry.developer}
                      </p>
                      <p className="text-sm">{entry.reason}</p>
                    </div>
                    <span className="shrink-0 text-xs font-semibold text-brand-secondary group-hover:underline">
                      →
                    </span>
                  </div>
                </>
              ) : (
                <>
                  <div
                    className={cn(
                      'relative flex h-28 items-end overflow-hidden p-5',
                      gradients[idx % gradients.length],
                    )}
                  >
                    <span className="font-mono-tabular rounded-full bg-obsidian/40 px-3 py-1 text-xs text-white/90 backdrop-blur-md">
                      {kind === 'audio' ? entry.modelId : entry.developer}
                    </span>
                  </div>
                  <div className="flex flex-1 flex-col p-6">
                    <h3 className="truncate font-heading text-base font-bold text-foreground">
                      {entry.name}
                    </h3>
                    <p className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-on-surface-variant">
                      {entry.reason}
                    </p>
                    <span className="mt-auto pt-4 text-xs font-semibold text-brand-secondary group-hover:underline">
                      →
                    </span>
                  </div>
                </>
              )}
            </a>
          ))
        )}
      </div>
    </section>
  );
}
