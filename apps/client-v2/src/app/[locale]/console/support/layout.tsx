import type { ReactNode } from 'react';
import { RouteMessages } from '../../../../i18n/server';

export default function SupportLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ locale: string }>;
}) {
  return (
    <RouteMessages scope="consoleSupport" params={params}>
      {children}
    </RouteMessages>
  );
}
