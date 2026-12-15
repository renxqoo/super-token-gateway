import type { ReactNode } from 'react';
import { RouteMessages } from '../../../../i18n/server';

export default function ModelsLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ locale: string }>;
}) {
  return (
    <RouteMessages scope="public" params={params}>
      {children}
    </RouteMessages>
  );
}
