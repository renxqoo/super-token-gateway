import type { ReactNode } from 'react';
import { useTranslations } from '../../../lib/i18n';
import { ConsolePageHeading } from '../index';

export function AnalyticsHeading({
  page,
  children,
}: {
  page: 'dashboard' | 'usage';
  children: ReactNode;
}) {
  const t = useTranslations('analytics');
  return <ConsolePageHeading title={t(`${page}.title`)}>{children}</ConsolePageHeading>;
}
