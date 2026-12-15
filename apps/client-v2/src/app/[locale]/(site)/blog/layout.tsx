import type { ReactNode } from 'react';
import { RouteMessages } from '../../../../i18n/server';

export default function BlogLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ locale: string }>;
}) {
  return (
    <RouteMessages scope="blog" params={params}>
      {children}
    </RouteMessages>
  );
}
