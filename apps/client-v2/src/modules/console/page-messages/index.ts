import { useMessages } from 'next-intl';
import { pageMessages } from '../../../i18n/page-messages';

export function useConsolePageMessages() {
  const data = pageMessages(useMessages(), 'consolePage');
  if (!data) throw new Error('Missing consolePage publication');
  return data;
}

export function formatConsoleTemplate(
  template: string,
  values: Record<string, string | number>,
): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) =>
    key in values ? String(values[key]) : `{${key}}`,
  );
}
