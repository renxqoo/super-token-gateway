import { ArrowRight } from 'lucide-react';
import { PublishedLink } from '../site';
import type { PublicHome } from './published-home-contract';

export function HomeExplore({ section }: { section: NonNullable<PublicHome['explore']> }) {
  return (
    <section
      id="explore"
      aria-labelledby="explore-title"
      className="mx-auto max-w-[1192px] scroll-mt-24 px-4 py-12 sm:px-6 lg:py-16"
    >
      <h2
        id="explore-title"
        className="mb-8 font-heading text-[32px] leading-[1.15] font-bold tracking-[-0.03em] text-balance wrap-anywhere text-[#0B0E14] sm:text-[38px] dark:text-foreground"
      >
        {section.title}
      </h2>
      <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
        {section.items.map(({ id, title, description, link }) => (
          <article
            key={id}
            className="relative flex min-w-0 flex-col rounded-[26px] bg-white p-6 wrap-anywhere shadow-[0_10px_36px_rgba(15,23,42,0.05)] dark:bg-card dark:ring-1 dark:ring-white/10"
          >
            <h3 className="font-heading text-lg font-bold tracking-tight text-foreground">
              {title}
            </h3>
            <p className="mt-3 mb-6 flex-1 text-[15px] leading-relaxed text-slate-600 dark:text-muted-foreground">
              {description}
            </p>
            <PublishedLink
              link={link}
              className="inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-brand-teal after:absolute after:inset-0 after:rounded-[26px] hover:underline focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:outline-ring"
            >
              {link.label}
              <ArrowRight aria-hidden="true" className="size-4 shrink-0 rtl:rotate-180" />
            </PublishedLink>
          </article>
        ))}
      </div>
    </section>
  );
}
