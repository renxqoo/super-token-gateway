'use client';
import { useTranslations } from '../../lib/i18n';

export function ShowcaseFeedback({ error, onRefresh }: { error?: string; onRefresh: () => void }) {
  const t = useTranslations();
  if (!error) return null;
  return (
    <div className="my-4 grid gap-2">
      <p role="alert" className="text-sm text-destructive">
        {t(`creation.${error}`)}
      </p>
      <button
        type="button"
        onClick={onRefresh}
        className="min-h-11 justify-self-start rounded-lg border border-divider px-3 text-sm hover:bg-surface-low focus-visible:outline-2"
      >
        {t('playground.retry')}
      </button>
    </div>
  );
}
