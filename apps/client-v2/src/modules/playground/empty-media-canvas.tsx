'use client';

import { AudioLines, Image as ImageIcon, Sparkles } from 'lucide-react';
import { cn } from '../../lib/cn';
import { useTranslations } from '../../lib/i18n';
import type { MediaKind } from './contract';

const WAVE_BARS = [
  { h: 'h-4', tone: 'bg-secondary-fixed-dim/70' },
  { h: 'h-7', tone: 'bg-secondary-fixed-dim' },
  { h: 'h-10', tone: 'bg-secondary-fixed-dim' },
  { h: 'h-6', tone: 'bg-secondary-fixed-dim/80' },
  { h: 'h-9', tone: 'bg-tertiary-container' },
  { h: 'h-12', tone: 'bg-tertiary-container' },
  { h: 'h-8', tone: 'bg-secondary-fixed-dim' },
  { h: 'h-10', tone: 'bg-secondary-fixed-dim/85' },
  { h: 'h-5', tone: 'bg-white/25' },
  { h: 'h-8', tone: 'bg-white/25' },
  { h: 'h-11', tone: 'bg-white/25' },
  { h: 'h-6', tone: 'bg-white/25' },
  { h: 'h-9', tone: 'bg-white/25' },
  { h: 'h-5', tone: 'bg-white/25' },
  { h: 'h-7', tone: 'bg-white/25' },
  { h: 'h-4', tone: 'bg-white/25' },
] as const;

export function EmptyMediaCanvas({ kind, light }: { kind: MediaKind; light: boolean }) {
  const t = useTranslations('playground');
  if (kind === 'audio') {
    return (
      <div className="flex flex-1 flex-col justify-center gap-4">
        <div className="space-y-5 rounded-2xl bg-white/[0.05] p-6">
          <div className="flex items-center gap-4">
            <div className="grid size-12 shrink-0 place-items-center rounded-full bg-white text-obsidian shadow-lg">
              <AudioLines className="size-5" aria-hidden />
            </div>
            <div className="flex h-12 min-w-0 flex-1 items-center gap-1 sm:gap-1.5" aria-hidden>
              {WAVE_BARS.map((bar, idx) => (
                <span key={idx} className={cn('w-1 rounded-full sm:w-1.5', bar.tone, bar.h)} />
              ))}
            </div>
          </div>
          <div className="rounded-xl bg-white/[0.04] px-4 py-3 text-start">
            <p className="text-sm font-semibold text-white/90">{t('audioEmpty')}</p>
            <p className="mt-1 text-xs leading-relaxed text-white/55">{t('audioHint')}</p>
          </div>
        </div>
      </div>
    );
  }
  return (
    <div
      className={cn(
        'flex flex-1 flex-col items-center justify-center rounded-2xl px-6 py-12 text-center',
        light
          ? 'my-auto aspect-video flex-none bg-surface-low dark:bg-white/[0.04]'
          : 'bg-white/[0.04]',
      )}
    >
      <div
        className={cn(
          'mb-4 grid size-14 place-items-center rounded-2xl',
          light
            ? 'bg-surface-low text-on-surface-variant dark:bg-white/10 dark:text-white/70'
            : 'bg-white/10 text-white/70',
        )}
      >
        {kind === 'image' ? (
          <ImageIcon className="size-6" aria-hidden />
        ) : (
          <Sparkles className="size-6" aria-hidden />
        )}
      </div>
      <p
        className={cn(
          'text-sm font-semibold',
          light ? 'text-foreground dark:text-white/90' : 'text-[#d1d5db]',
        )}
      >
        {t(`${kind}Empty`)}
      </p>
      <p
        className={cn(
          'mt-1.5 max-w-xs text-xs leading-relaxed',
          light ? 'text-on-surface-variant dark:text-white/55' : 'text-[#9ca3af]',
        )}
      >
        {t(`${kind}Hint`)}
      </p>
    </div>
  );
}
