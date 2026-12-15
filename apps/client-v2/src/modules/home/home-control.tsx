import { cn } from '../../lib/cn';
import type { PublicHome } from './published-home-contract';
import type { PublicAsset } from '../site';

function Illustration({ asset }: { asset: PublicAsset }) {
  return (
    <img
      className="h-44 w-full rounded-2xl object-cover"
      loading="lazy"
      src={asset.url}
      alt={asset.decorative ? '' : asset.alt}
    />
  );
}

export function HomeAggregatorBento({ section }: { section: PublicHome['unifiedApi'] }) {
  return (
    <section className="relative w-full overflow-hidden bg-[#0B0E14] dark:bg-surface-dim py-14 text-white sm:py-20">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -top-32 start-1/4 size-[500px] rounded-full bg-[#0E7490]/15 dark:bg-white/5 blur-[120px]"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -bottom-32 end-1/4 size-[500px] rounded-full bg-[#F59E0B]/10 dark:bg-white/5 blur-[120px]"
      />
      <div className="relative mx-auto max-w-[1192px] px-5 wrap-anywhere sm:px-6">
        <h2 className="max-w-[680px] font-heading text-[32px] leading-[1.15] font-bold tracking-[-0.03em] text-balance sm:text-[38px]">
          {section.title}
        </h2>
        <div className="mt-10 grid grid-cols-1 gap-5 empty:hidden lg:grid-cols-2">
          {section.items.map((item, index) => (
            <div
              key={item.id}
              className={cn(
                'flex min-w-0 flex-col justify-between gap-6 rounded-[26px] bg-[#12161F] dark:bg-card p-6 shadow-[0_12px_40px_rgba(0,0,0,0.3)] sm:p-8',
                index === 0 && 'lg:col-span-2 lg:flex-row lg:items-center',
              )}
            >
              <div className="min-w-0 max-w-[620px]">
                <h3 className="mb-3 font-heading text-xl font-bold">{item.title}</h3>
                <p className="text-[15px] leading-[1.6] text-slate-300 dark:text-on-surface-variant">
                  {item.description}
                </p>
              </div>
              {item.illustration && (
                <div className={cn('w-full', index === 0 && 'lg:w-[42%]')}>
                  <Illustration asset={item.illustration} />
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

export function HomeControl({ home }: { home: PublicHome }) {
  const section = home.benefits;
  return (
    <section className="mx-auto max-w-[1192px] px-5 py-14 wrap-anywhere sm:px-6 sm:py-16">
      <h2 className="mb-10 text-center font-heading text-[32px] leading-[1.15] font-bold tracking-[-0.03em] text-balance text-foreground sm:text-[38px]">
        {section.title}
      </h2>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,280px),1fr))] gap-6">
        {section.items.map((item) => (
          <article
            key={item.id}
            className="rounded-[26px] bg-card p-6 shadow-[0_10px_36px_rgba(15,23,42,0.05)] dark:shadow-[0_12px_36px_rgba(0,0,0,0.36)]"
          >
            {item.illustration && (
              <div className="mb-6">
                <Illustration asset={item.illustration} />
              </div>
            )}
            <h3 className="mb-2 font-heading text-[19px] font-bold text-foreground">
              {item.title}
            </h3>
            <p className="text-[14px] leading-[1.6] text-muted-foreground">{item.description}</p>
          </article>
        ))}
      </div>
    </section>
  );
}
