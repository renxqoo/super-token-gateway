'use client';

import { useFormattingLocale } from '../../lib/i18n';
import type { HomeCatalogModel, HomeCatalogSection } from './home-catalog-contract';
import type { PublicHome } from './published-home-contract';
import { PublishedLink } from '../site';
import { extractCompactRate, type CompactModelRate } from './home-price-helpers';
import { HomeRateUnit } from './home-catalog-price';

export function HomePricingSection({
  section,
  pricing,
}: {
  section: HomeCatalogSection;
  pricing: PublicHome['pricing'];
}) {
  const formattingLocale = useFormattingLocale();
  const models = new Map(section.models.map((model) => [model.id, model]));
  const entries = pricing.models.flatMap((id) => {
    const model = models.get(id);
    if (!model) return [];
    const summary = extractCompactRate(model.price, formattingLocale);
    return summary && summary.discountPercent !== null ? [{ model, summary }] : [];
  });
  return (
    <section className="mx-auto max-w-[1192px] px-6 py-16" id="pricing">
      <h2 className="mb-3 font-heading text-[32px] leading-[1.15] font-bold tracking-[-0.03em] text-[#0B0E14] sm:text-[38px] dark:text-foreground">
        {pricing.title}
      </h2>

      <p className="mb-7 max-w-[680px] text-[15px] leading-[1.6] text-pretty text-[#475569] dark:text-muted-foreground">
        {pricing.description}
      </p>

      {pricing.pricingLink && (
        <PublishedLink
          link={pricing.pricingLink}
          className="inline-flex items-center gap-2 rounded-full bg-[#0B0E14] px-5 py-2.5 text-[13px] font-semibold text-white transition-colors hover:bg-[#1E293B] dark:bg-primary dark:text-primary-foreground dark:hover:bg-primary-hover"
        >
          {pricing.pricingLink.label}{' '}
          <span aria-hidden="true" className="inline-block rtl:rotate-180">
            →
          </span>
        </PublishedLink>
      )}

      {entries.length > 0 && (
        <div className="mt-8 grid grid-cols-1 gap-5 md:grid-cols-2 lg:grid-cols-3">
          {entries.map(({ model, summary }) => (
            <DiscountCard key={model.slug} model={model} summary={summary} />
          ))}
        </div>
      )}
    </section>
  );
}

function DiscountCard({ model, summary }: { model: HomeCatalogModel; summary: CompactModelRate }) {
  const ratioWidth = Math.max(8, Math.min(100, Math.round(100 - (summary.discountPercent ?? 0))));
  return (
    <a
      href={model.href}
      className="group flex flex-col justify-between rounded-[26px] bg-white p-6 shadow-[0_10px_36px_rgba(15,23,42,0.05)] transition-transform duration-200 hover:-translate-y-0.5 dark:bg-card dark:shadow-[0_12px_36px_rgba(0,0,0,0.36)]"
    >
      <div className="mb-4 flex items-center justify-between gap-2">
        <h3 className="font-heading min-w-0 truncate text-[16px] font-bold text-[#0B0E14] transition-colors group-hover:text-[#0E7490] dark:text-foreground dark:group-hover:text-brand-secondary-dim">
          {model.name}
        </h3>
        {summary.discountPercent ? (
          <span className="font-mono-tabular shrink-0 rounded-full bg-[#ECFDF5] px-2.5 py-1 text-[11px] font-semibold text-[#047857] dark:bg-savings-surface dark:text-savings-foreground">
            -{summary.discountPercent.toFixed(1)}%
          </span>
        ) : null}
      </div>
      <div className="font-mono-tabular mb-4 flex flex-wrap items-baseline gap-2 wrap-anywhere">
        <span className="text-[22px] font-bold text-[#0B0E14] dark:text-foreground">
          <bdi dir="ltr">{summary.amount}</bdi>{' '}
          <span className="text-[14px] font-semibold text-[#475569] dark:text-muted-foreground">
            <HomeRateUnit unit={summary.unit} />
          </span>
        </span>
        {summary.standardAmount && (
          <span className="text-[13px] text-[#94A3B8] line-through dark:text-text-tertiary">
            <bdi dir="ltr">{summary.standardAmount}</bdi>
          </span>
        )}
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#F5F6F8] dark:bg-surface-low">
        <div
          className="h-full rounded-full bg-gradient-to-r from-[#0EA5E9] to-[#10B981] dark:from-muted-foreground dark:to-foreground"
          style={{ width: `${ratioWidth}%` }}
        />
      </div>
    </a>
  );
}
