'use client';

import { RadioGroup } from '@base-ui/react/radio-group';
import { Radio } from '@base-ui/react/radio';
import {
  ArrowLeft,
  AudioLines,
  Clapperboard,
  CodeXml,
  ImageIcon,
  Sparkles,
  UserRound,
} from 'lucide-react';
import { Link, useRouter } from '../../lib/navigation';
import { useFormattingLocale, useLocale, useTranslations } from '../../lib/i18n';
import { formatMicroCredits } from '../../lib/credits';
import { getDocumentationHref } from '../../lib/documentation';
import { getAuthReturnTo, useAuth } from '../auth';
import { useWalletQuery } from '../console/billing/query';
import { useStudioLabels } from '../playground';
import { creationHref, type CreationData } from './contract';

const modes = [
  ['image', ImageIcon],
  ['video', Clapperboard],
  ['audio', AudioLines],
  ['text', Sparkles],
] as const;

export function StudioToolbar({
  data,
  locked,
  topUp,
  retain,
}: {
  data: CreationData;
  locked: boolean;
  topUp?: () => void;
  retain?: () => string | undefined;
}) {
  const labels = useStudioLabels();
  const t = useTranslations('catalog');
  const locale = useLocale();
  const router = useRouter();
  const { isLogin, user } = useAuth();
  const { selectedModel: model } = data;
  const name = user?.displayName?.trim() ?? user?.username?.trim();
  return (
    <div className="flex min-h-16 flex-wrap items-center justify-between gap-x-2 gap-y-1 bg-card/95 px-3 py-2 shadow-[0_4px_20px_rgba(15,23,42,0.04)] backdrop-blur-md sm:px-6 lg:flex-nowrap">
      <div className="flex shrink-0 items-center gap-2 xl:gap-3">
        <h1 className="text-sm font-medium max-sm:sr-only">{labels('title')}</h1>
        <Link
          href="/creative-hub"
          className="inline-flex min-h-7 items-center gap-1 rounded-full bg-surface-low px-3 py-1 text-xs font-medium text-on-surface-variant hover:bg-surface-container"
        >
          <ArrowLeft aria-hidden className="size-3 rtl:-scale-x-100" />
          {labels('hub')}
        </Link>
      </div>
      <RadioGroup
        aria-label={t('publishedFilters.output')}
        value={data.kind}
        disabled={locked}
        onValueChange={(value) => {
          const mode = modes.find(([kind]) => kind === value);
          if (mode && !locked) router.push(creationHref({ kind: mode[0] }, data.route));
        }}
        className="order-last mx-auto flex max-w-full min-w-0 basis-full gap-0.5 overflow-x-auto rounded-full bg-surface-low p-1 [scrollbar-width:none] sm:max-lg:mx-[15%] lg:order-none lg:basis-auto"
      >
        {modes.map(([kind, Icon]) => (
          <Radio.Root
            key={kind}
            value={kind}
            className="inline-flex min-h-8 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-full px-2 py-1.5 text-[13px] font-medium whitespace-nowrap text-on-surface-variant transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring data-checked:bg-primary data-checked:font-semibold data-checked:text-primary-foreground data-checked:shadow-xs data-disabled:opacity-50 xl:px-4"
          >
            <Icon aria-hidden className="hidden size-4 shrink-0 sm:block" />
            {kind === 'text' ? labels('chat') : t(`publishedModalities.${kind}`)}
          </Radio.Root>
        ))}
      </RadioGroup>
      <div className="flex min-w-0 items-center gap-2 text-xs font-medium xl:gap-3">
        <a
          href={model?.apiHref ?? getDocumentationHref(locale)}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={labels('api')}
          className="inline-flex min-h-8 shrink-0 items-center gap-1.5 rounded-full bg-surface-low px-2.5 hover:bg-surface-container xl:px-3.5"
        >
          <CodeXml aria-hidden className="size-4 text-on-surface-variant" />
          <span className="hidden xl:block">{labels('api')}</span>
        </a>
        {isLogin ? (
          <>
            <StudioBalance topUp={topUp} />
            <Link
              href="/console/profile"
              aria-label={name ?? labels('account')}
              className="grid size-8 shrink-0 place-items-center rounded-full bg-surface-high font-semibold uppercase hover:bg-surface-highest sm:size-9"
            >
              {name ? name.slice(0, 2) : <UserRound className="size-4" aria-hidden />}
            </Link>
          </>
        ) : (
          <StudioSignIn data={data} retain={retain} />
        )}
      </div>
    </div>
  );
}

function StudioSignIn({ data, retain }: { data: CreationData; retain?: () => string | undefined }) {
  const router = useRouter();
  const t = useTranslations('studio');
  const next = creationHref({ ...data.query, kind: data.kind }, data.route);
  return (
    <Link
      href={`/login?next=${encodeURIComponent(next)}`}
      onClick={(event) => {
        if (
          !retain ||
          event.metaKey ||
          event.ctrlKey ||
          event.altKey ||
          event.shiftKey ||
          event.button !== 0
        )
          return;
        event.preventDefault();
        const target = getAuthReturnTo(retain() ?? next);
        router.push(`/login?next=${encodeURIComponent(target)}`);
      }}
      className="rounded-full bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground hover:bg-primary-hover"
    >
      {t('signIn')}
    </Link>
  );
}

function StudioBalance({ topUp }: { topUp?: () => void }) {
  const wallet = useWalletQuery().data;
  const locale = useFormattingLocale();
  const media = useTranslations('mediaStudio');
  const t = useTranslations('playground');
  return (
    <div className="inline-flex min-w-0 items-center gap-2.5 rounded-full bg-card shadow-sm sm:py-1 sm:ps-3 sm:pe-1.5">
      {wallet && (
        <span className="hidden min-w-0 items-center gap-2 sm:flex">
          <span className="size-2 shrink-0 rounded-full bg-success" />
          <bdi className="max-w-40 truncate font-mono-tabular text-[12.5px] font-bold">
            {media('credits', {
              amount: formatMicroCredits(wallet.balanceMicro, locale, { fractionDigits: 2 }),
            })}
          </bdi>
        </span>
      )}
      <Link
        href="/console/billing"
        onClick={
          topUp
            ? (event) => {
                event.preventDefault();
                topUp();
              }
            : undefined
        }
        aria-label={t('topUp')}
        className="inline-flex min-h-7 shrink-0 items-center gap-1 rounded-full bg-primary px-2.5 text-[11.5px] font-semibold text-primary-foreground hover:bg-primary-hover"
      >
        + <span className="hidden sm:inline">{t('topUp')}</span>
      </Link>
    </div>
  );
}
