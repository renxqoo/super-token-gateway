import type { ReactNode } from 'react';
import { RouteMessages } from '../../../../i18n/server';

export default function PricingLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ locale: string }>;
}) {
  return (
    <RouteMessages scope="pricing" params={params}>
      {children}
    </RouteMessages>
  );
}
