import type { ReactNode } from 'react';
import { RouteMessages } from '../../../../i18n/server';

export default function OrdersLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ locale: string }>;
}) {
  return (
    <RouteMessages scope="consoleOrders" params={params}>
      {children}
    </RouteMessages>
  );
}
