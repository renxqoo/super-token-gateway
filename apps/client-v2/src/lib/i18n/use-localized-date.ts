import { useFormatter, useTranslations } from 'next-intl';

export function useLocalizedDate() {
  const format = useFormatter();
  const t = useTranslations('site.dates');
  return (timestamp: string, includeYear = true) => {
    const date = new Date(timestamp);
    return t(includeYear ? 'full' : 'short', {
      year: format.number(date.getUTCFullYear(), { useGrouping: false }),
      month: t(`months.${date.getUTCMonth() + 1}`),
      day: format.number(date.getUTCDate(), { useGrouping: false }),
    });
  };
}
