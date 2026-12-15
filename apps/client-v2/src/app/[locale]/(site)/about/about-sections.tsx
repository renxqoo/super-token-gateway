import { Link } from '../../../../lib/navigation';
import { PublishedLink } from '../../../../modules/site';
import type { AboutMessages } from './messages';

const CLOSING_OBSIDIAN_GLOW =
  'linear-gradient(to bottom, transparent 68%, #0b0e14 100%), radial-gradient(ellipse 42% 85% at 18% 42%, rgba(245, 158, 11, 0.14) 0%, transparent 72%), radial-gradient(ellipse 38% 75% at 82% 72%, rgba(14, 165, 233, 0.08) 0%, transparent 72%)';

export function AboutHero({ title, description }: { title: string; description: string }) {
  return (
    <header className="relative isolate overflow-hidden rounded-b-[32px] px-5 pt-28 pb-24 text-center md:pt-36 md:pb-32">
      <img
        src="/assets/v1/alpine-hero.jpg"
        alt=""
        className="absolute inset-0 -z-20 size-full object-cover object-center dark:opacity-50"
      />
      <div
        aria-hidden="true"
        className="absolute inset-0 -z-10 bg-gradient-to-b from-surface/95 via-surface/85 to-surface/30 dark:from-obsidian/95 dark:via-obsidian/75 dark:to-obsidian/50"
      />
      <h1 className="mx-auto max-w-5xl font-heading text-4xl leading-[1.12] font-extrabold tracking-[-0.04em] text-balance wrap-anywhere sm:text-5xl lg:text-[64px]">
        {title}
      </h1>
      <p className="mx-auto mt-5 max-w-2xl text-base leading-relaxed text-pretty wrap-anywhere sm:text-lg">
        {description}
      </p>
    </header>
  );
}

export function AboutClosingCta({ copy }: { copy: AboutMessages }) {
  return (
    <section
      className="w-full overflow-hidden bg-[#0B0E14] pt-20 text-white dark:bg-footer-background dark:bg-none!"
      style={{ backgroundImage: CLOSING_OBSIDIAN_GLOW }}
    >
      <div className="mx-auto max-w-7xl px-6">
        <div className="border-b border-white/10 pb-20 text-center">
          <div className="mx-auto max-w-2xl">
            <h2 className="mb-6 font-heading text-3xl font-extrabold tracking-[-0.03em] text-white sm:text-5xl">
              {copy.closingTitle}
            </h2>
            <div className="flex flex-wrap items-center justify-center gap-4">
              <PublishedLink
                link={{
                  kind: 'action',
                  action: 'console',
                  section: 'keys',
                  label: copy.closingPrimaryCta,
                }}
                className="rounded-full bg-white px-7 py-3.5 text-sm font-semibold text-[#0c0f10] dark:text-primary-foreground transition-all hover:opacity-90 active:scale-[0.98]"
              >
                {copy.closingPrimaryCta}
              </PublishedLink>
              <Link
                href="/models"
                className="rounded-full bg-white/10 px-7 py-3.5 text-sm font-semibold text-white transition-colors hover:bg-white/15"
              >
                {copy.closingSecondaryCta}
              </Link>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
