'use client';

import type { Ref } from 'react';
import { Link } from '../../lib/navigation';
import { useTranslations } from '../../lib/i18n';
import { cn } from '../../lib/cn';
import { usePublishedSite } from '../../modules/site';

export function Wordmark({
  className,
  tone = 'light',
  size = 'default',
  onNavigate,
  ref,
}: {
  className?: string;
  tone?: 'light' | 'dark';
  size?: 'default' | 'lg';
  onNavigate?: () => void;
  ref?: Ref<HTMLAnchorElement>;
}) {
  const t = useTranslations('site');
  const logo = usePublishedSite()?.brand.logo;
  return (
    <Link
      ref={ref}
      href="/"
      onNavigate={onNavigate}
      aria-label={t('homeLabel')}
      className={cn(
        'group inline-flex w-fit shrink-0 items-center gap-2.5 whitespace-nowrap',
        className,
      )}
    >
      {logo && (
        <img
          src={logo.url}
          alt=""
          className={cn('shrink-0 object-contain', size === 'lg' ? 'size-6' : 'size-5')}
        />
      )}
      <span
        className={cn(
          'font-heading font-extrabold',
          size === 'lg' ? 'text-[19px] tracking-[-0.03em]' : 'text-[15px] tracking-tight',
          tone === 'dark' ? 'text-white text-[16px]' : 'text-[#0B0E14] dark:text-foreground',
        )}
      >
        OneAster
      </span>
    </Link>
  );
}
