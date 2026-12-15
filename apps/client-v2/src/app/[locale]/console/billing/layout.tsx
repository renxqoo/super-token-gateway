import type { ReactNode } from 'react';
import { RouteMessages } from '../../../../i18n/server';

export default function BillingLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ locale: string }>;
}) {
  return (
    <RouteMessages scope="consoleBilling" params={params}>
      {children}
    </RouteMessages>
  );
}
