import { PublishedLink } from '../site';
import type { PublicHome } from './published-home-contract';

export function HomeClosing({ home }: { home: PublicHome }) {
  return (
    <section className="mx-auto max-w-[1192px] px-6 pb-16" id="get-key">
      <div className="relative overflow-hidden rounded-[28px] bg-[#0B0E14] dark:bg-card p-10 text-center shadow-[0_20px_50px_rgba(15,23,42,0.16)] sm:p-12">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-24 start-1/3 size-80 rounded-full bg-[#0E7490]/20 dark:bg-white/10 blur-[100px]"
        />
        <div className="relative z-10 mx-auto max-w-[620px]">
          <h2 className="mb-4 font-heading text-[30px] leading-[1.15] font-bold tracking-[-0.03em] text-white sm:text-[36px]">
            {home.closing.title}
          </h2>
          <p className="mb-8 text-[15px] leading-[1.6] text-slate-300 dark:text-on-surface-variant">
            {home.closing.description}
          </p>
          <div className="flex flex-wrap items-center justify-center gap-3.5">
            <PublishedLink
              link={home.closing.primaryLink}
              className="rounded-full bg-white px-6 py-3 text-[14px] font-semibold text-[#0B0E14] transition-colors hover:bg-slate-100 dark:text-primary-foreground dark:hover:bg-primary-hover"
            >
              {home.closing.primaryLink.label} →
            </PublishedLink>
            {home.closing.secondaryLink && (
              <PublishedLink
                link={home.closing.secondaryLink}
                className="rounded-full bg-white/10 px-6 py-3 text-[14px] font-medium text-white transition-colors hover:bg-white/15"
              >
                {home.closing.secondaryLink.label}
              </PublishedLink>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
