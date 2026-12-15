import { useTranslations } from '../../../lib/i18n';

export function CatalogEmpty() {
  const t = useTranslations('catalog');
  return (
    <li className="catalog-empty col-span-full rounded-panel border border-border bg-surface px-5 py-12 text-center">
      <h2 className="text-xl leading-[1.6] font-medium tracking-[-.03em]">{t('noMatches')}</h2>
      <p className="mt-3 mb-6 text-sm leading-[1.6] text-muted-foreground">{t('noMatchesHelp')}</p>
    </li>
  );
}
