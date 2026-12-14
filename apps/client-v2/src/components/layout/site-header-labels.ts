import { useTranslations } from '../../lib/i18n';

const siteLabels: Partial<Record<string, string>> = {
  models: 'site.models',
  directory: 'site.models',
  explore: 'site.explore',
  all: 'site.contentFeedback.browseModels',
};

export function useHeaderLabels() {
  const t = useTranslations();
  return (key: string) => {
    const path = `headerMenu.${key}`;
    if (t.has(path)) return t(path);
    const fallback = siteLabels[key];
    return fallback ? t(fallback) : undefined;
  };
}
