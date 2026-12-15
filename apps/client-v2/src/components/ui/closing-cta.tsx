import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';

type ClosingCtaVariant = 'contained' | 'banner' | 'fullbleed' | 'luminous' | 'canvas';

export function ClosingCta({
  eyebrow,
  title,
  description,
  actions,
  id,
  variant = 'contained',
  className,
}: {
  eyebrow?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  actions: ReactNode;
  id?: string;
  variant?: ClosingCtaVariant;
  className?: string;
}) {
  if (variant === 'banner') {
    return (
      <div
        id={id}
        className={cn(
          'dark-bento-glow relative overflow-hidden rounded-[28px] px-8 py-10 text-white ambient-shadow-lg sm:px-12 sm:py-12',
          className,
        )}
      >
        <div className="relative z-10 flex flex-col justify-between gap-6 md:flex-row md:items-center">
          <div className="max-w-xl">
            {eyebrow && (
              <p className="font-mono-tabular mb-2 text-xs font-semibold tracking-widest text-tertiary-container uppercase">
                {eyebrow}
              </p>
            )}
            <h2 className="font-heading text-2xl font-bold tracking-tight text-white sm:text-3xl">
              {title}
            </h2>
            {description && (
              <p className="mt-2.5 text-sm leading-relaxed text-white/75 sm:text-base">
                {description}
              </p>
            )}
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-3">{actions}</div>
        </div>
      </div>
    );
  }

  if (variant === 'fullbleed') {
    return (
      <section
        id={id}
        className={cn(
          'cta-shader relative overflow-hidden border-b border-white/10 px-6 py-20 text-center text-white',
          className,
        )}
      >
        <div className="relative z-10 mx-auto max-w-3xl">
          {eyebrow && (
            <p className="font-mono-tabular mb-3 text-xs font-semibold tracking-widest text-tertiary-container uppercase">
              {eyebrow}
            </p>
          )}
          <h2 className="font-heading text-3xl font-extrabold tracking-tight text-white sm:text-5xl">
            {title}
          </h2>
          {description && (
            <p className="mx-auto mt-4 max-w-xl text-sm leading-relaxed text-white/80 sm:text-base">
              {description}
            </p>
          )}
          <div className="mt-8 flex flex-wrap items-center justify-center gap-3.5">{actions}</div>
        </div>
      </section>
    );
  }

  if (variant === 'luminous' || variant === 'canvas') {
    return (
      <div
        id={id}
        className={cn(
          variant === 'luminous'
            ? 'ambient-card rounded-[32px] bg-card px-8 py-12 text-center sm:px-14 sm:py-16'
            : 'px-6 py-20 text-center',
          className,
        )}
      >
        <div className="mx-auto max-w-3xl">
          {eyebrow && (
            <p className="font-mono-tabular mb-3 text-xs font-semibold tracking-widest text-brand-secondary uppercase">
              {eyebrow}
            </p>
          )}
          <h2 className="font-heading text-3xl font-extrabold tracking-tight text-foreground sm:text-[42px] sm:leading-[1.12]">
            {title}
          </h2>
          {description && (
            <p className="mx-auto mt-4 max-w-xl text-sm leading-relaxed text-on-surface-variant sm:text-base">
              {description}
            </p>
          )}
          <div className="mt-8 flex flex-wrap items-center justify-center gap-3.5">{actions}</div>
        </div>
      </div>
    );
  }

  return (
    <div
      id={id}
      className={cn(
        'cta-shader relative overflow-hidden rounded-3xl p-10 text-center text-white ambient-shadow-lg sm:p-16',
        className,
      )}
    >
      <div className="relative z-10 mx-auto max-w-2xl">
        {eyebrow && (
          <p className="font-mono-tabular mb-3 text-xs font-semibold tracking-widest text-tertiary-container uppercase">
            {eyebrow}
          </p>
        )}
        <h2 className="font-heading text-3xl font-black tracking-tight text-white sm:text-4xl">
          {title}
        </h2>
        {description && (
          <p className="mx-auto mt-4 max-w-xl text-sm leading-relaxed text-white/80 sm:text-base">
            {description}
          </p>
        )}
        <div className="mt-8 flex flex-wrap items-center justify-center gap-3.5">{actions}</div>
      </div>
    </div>
  );
}
