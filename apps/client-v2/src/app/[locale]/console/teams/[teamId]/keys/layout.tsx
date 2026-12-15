import type { ReactNode } from 'react';
import { RouteMessages } from '../../../../../../i18n/server';

export default function TeamKeysLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ locale: string; teamId: string }>;
}) {
  return (
    <RouteMessages scope="consoleKeys" params={params}>
      {children}
    </RouteMessages>
  );
}
