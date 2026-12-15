'use client';

import { CloudOff, FileSearch, PackageOpen } from 'lucide-react';
import { useId, useTransition } from 'react';
import { useTranslations } from '../../lib/i18n';
import { useRouter } from '../../lib/navigation';
import { cn } from '../../lib/cn';
import { Button } from '../ui/button';
import { ButtonLink } from '../ui/button-link';
import { Container } from '../ui/container';
import { Icon } from '../ui/icon';

export function ContentEmpty({
  page = false,
  variant = 'unavailable',
  title,
  message,
  heading,
}: {
  page?: boolean;
  variant?: 'unavailable' | 'not-found' | 'empty';
  title?: string;
  message?: string;
  heading?: 'h1' | 'h2';
}) {
  const t = useTranslations('site.contentFeedback');
  const router = useRouter();
  const [pending, retry] = useTransition();
  const id = useId();
  const missing = variant === 'not-found';
  const unavailable = variant === 'unavailable';
  const stateIcons = { unavailable: CloudOff, 'not-found': FileSearch, empty: PackageOpen };
  const StateIcon = stateIcons[variant];
  const state = missing ? 'notFound' : variant;
  const Heading = heading ?? (page ? 'h1' : 'h2');
  const content = (
    <section
      aria-labelledby={id}
      aria-busy={pending}
      className={cn(
        'col-span-full flex w-full flex-col items-center justify-center rounded-2xl border bg-background px-5 py-12 text-center sm:px-8 sm:py-16',
        page ? 'min-h-[400px]' : 'min-h-80',
      )}
    >
      <span className="mb-6 grid size-16 place-items-center rounded-2xl border bg-secondary/60 text-muted-foreground">
        <StateIcon className="size-7" strokeWidth={1.5} aria-hidden="true" />
      </span>
      <div role="status" className="max-w-md space-y-3">
        <Heading
          id={id}
          className="text-xl font-semibold tracking-tight text-foreground sm:text-2xl"
        >
          {title ?? t(`${state}Title`)}
        </Heading>
        <p className="text-sm leading-7 text-muted-foreground">
          {message ?? t(`${state}Description`)}
        </p>
      </div>
      <div className="mt-7 flex w-full max-w-sm flex-col justify-center gap-3 sm:w-auto sm:max-w-none sm:flex-row">
        {unavailable ? (
          <Button
            disabled={pending}
            className="gap-2 rounded-xl px-5"
            onClick={() => retry(() => router.refresh())}
          >
            <Icon name="refresh" className={pending ? 'motion-safe:animate-spin' : undefined} />
            {t(pending ? 'retrying' : 'retry')}
          </Button>
        ) : (
          <ButtonLink href="/models" className="gap-2 rounded-xl px-5">
            {t('browseModels')}
            <Icon name="arrow-right" className="rtl:rotate-180" />
          </ButtonLink>
        )}
        <ButtonLink href="/" variant="outline" className="rounded-xl px-5">
          {t('backHome')}
        </ButtonLink>
      </div>
    </section>
  );
  if (!page) return content;
  return (
    <main id="main" className="flex min-h-[65vh] items-center py-10 sm:py-16">
      <Container className="w-full max-w-[820px]">{content}</Container>
    </main>
  );
}
