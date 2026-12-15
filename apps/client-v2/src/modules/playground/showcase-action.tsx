'use client';
import { useTranslations } from '../../lib/i18n';
import type { PlaygroundExample, VisualCapabilities } from './contract';
import { supportsShowcaseRecipe } from './showcase-eligibility';

export function ShowcaseAction({
  example,
  capabilities,
  preparing,
  onApply,
  onRefresh,
  prominent = false,
}: {
  example: PlaygroundExample;
  capabilities?: VisualCapabilities;
  preparing?: string;
  onApply: () => void;
  onRefresh: () => void;
  prominent?: boolean;
}) {
  const t = useTranslations();
  const common = useTranslations('playground');
  const item = example.showcase;
  if (item?.usage !== 'remix')
    return <span className="text-xs text-on-surface-variant">{t('creation.previewOnly')}</span>;
  const ready = item.recipe && supportsShowcaseRecipe(item.recipe, capabilities);
  if (!ready)
    return (
      <div className="grid gap-2">
        <p role="status" className="text-xs text-on-surface-variant">
          {t('creation.recipeUnavailable')}
        </p>
        <button
          type="button"
          disabled={Boolean(preparing)}
          onClick={onRefresh}
          className="min-h-11 rounded-lg border border-divider px-3 text-sm hover:bg-surface-low focus-visible:outline-2 disabled:opacity-60"
        >
          {common('retry')}
        </button>
      </div>
    );
  return (
    <button
      type="button"
      disabled={Boolean(preparing)}
      aria-busy={preparing === example.key}
      onClick={onApply}
      className={`min-h-8 w-full rounded-full px-2 py-1.5 text-xs font-medium focus-visible:outline-2 disabled:opacity-60 ${prominent ? 'min-h-11 bg-primary text-sm text-primary-foreground hover:bg-primary-hover' : 'bg-surface-container text-brand-secondary hover:bg-secondary-container'}`}
    >
      {t(preparing === example.key ? 'creation.preparingRecipe' : 'creation.useTemplate')}
    </button>
  );
}
