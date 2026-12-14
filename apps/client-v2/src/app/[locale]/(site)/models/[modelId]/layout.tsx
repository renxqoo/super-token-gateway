import type { ReactNode } from 'react';
import { RouteMessages } from '../../../../../i18n/server';

export default function ModelLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ locale: string }>;
}) {
  return (
    <RouteMessages scope="playground" params={params}>
      {children}
    </RouteMessages>
  );
}
