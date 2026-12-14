'use client';

import { CopyButton } from '../../components/ui/copy-button';
import { useTranslations } from '../../lib/i18n';
import { useStudioLabels } from './studio-labels';

export function StudioCodeExample({ code }: { code?: string }) {
  const labels = useStudioLabels();
  const t = useTranslations('playground');
  if (!code) return null;
  return (
    <CopyButton
      value={code}
      label={labels('curl')}
      copiedLabel={t('copied')}
      failedLabel={t('copyFailed')}
      className="mt-3 rounded-full bg-surface-low text-on-surface-variant hover:bg-surface-container hover:text-foreground"
    />
  );
}

export function StudioIdentifier({ value }: { value?: string }) {
  const t = useTranslations('playground');
  if (!value) return null;
  return (
    <CopyButton
      key={value}
      value={value}
      label={value}
      copiedLabel={t('copied')}
      failedLabel={t('copyFailed')}
      className="max-w-36 flex-row-reverse rounded bg-surface-low px-2 py-1 font-mono-tabular text-xs text-on-surface-variant hover:text-foreground [&>span]:truncate [&>svg]:shrink-0"
    />
  );
}
