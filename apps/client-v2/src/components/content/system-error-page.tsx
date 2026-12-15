import { ArrowLeft } from 'lucide-react';
import { getSystemErrorTranslator } from '../../i18n/system-error-messages';
import { BrandMark } from '../ui/brand-mark';
import { buttonVariants } from '../ui/button-variants';
import { Container } from '../ui/container';
import { cn } from '../../lib/cn';
import { ReloadPageButton } from './reload-page-button';

export function SystemErrorPage({
  status,
  locale,
  retryHref,
}: {
  status: 404 | 503;
  locale: string;
  retryHref?: string;
}) {
  const t = getSystemErrorTranslator(locale);
  return (
    <div className="relative flex min-h-svh flex-col overflow-hidden bg-canvas text-foreground">
      <header className="relative z-10 py-7 sm:py-9">
        <Container width="home">
          <a href="/" className="inline-flex items-center gap-2.5 rounded-sm">
            <BrandMark className="size-8" />
            <span className="font-heading text-[25px] font-bold tracking-[-0.04em]">OneAster</span>
          </a>
        </Container>
      </header>
      <main
        id="main"
        className="relative flex flex-1 items-center justify-center px-6 py-8 sm:py-10"
      >
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_center,var(--brand-teal),transparent_60%)] opacity-[.06]"
        />
        <div className="relative w-full max-w-xl text-center">
          <div aria-hidden="true" dir="ltr" className="relative mx-auto mb-8 w-fit sm:mb-10">
            <span className="font-heading block text-[clamp(7rem,min(26vw,28svh),15rem)] leading-none font-extrabold tracking-[-0.06em] text-foreground/90">
              {status}
            </span>
            <span className="absolute -end-3 top-0 grid size-12 rotate-12 place-items-center rounded-2xl border border-divider bg-surface-lowest shadow-card sm:-end-8 sm:top-2 sm:size-16">
              <BrandMark className="size-7 sm:size-9" />
            </span>
          </div>
          <h1 className="text-2xl leading-tight font-medium tracking-tight sm:text-4xl">
            {t('title')}
          </h1>
          <p className="mx-auto mt-4 max-w-md text-sm leading-7 text-muted-foreground sm:text-base">
            {t('description')}
          </p>
          <div className="mx-auto mt-8 flex max-w-xs flex-col justify-center gap-3 sm:max-w-none sm:flex-row">
            <a href="/" className={cn(buttonVariants(), 'rounded-full px-6')}>
              <ArrowLeft aria-hidden="true" className="rtl:rotate-180" />
              {t('backHome')}
            </a>
            {retryHref ? (
              <a
                href={retryHref}
                className={cn(buttonVariants({ variant: 'outline' }), 'rounded-full px-6')}
              >
                {t('retry')}
              </a>
            ) : (
              <ReloadPageButton label={t('retry')} />
            )}
          </div>
        </div>
      </main>
      <footer className="relative py-5 text-center text-xs text-muted-foreground">
        <span className="mx-auto mb-6 block h-px w-12 bg-border" aria-hidden="true" />
        OneAster
      </footer>
    </div>
  );
}
