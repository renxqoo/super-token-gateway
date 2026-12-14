import type { ReactNode } from 'react';
import { SiteFrame } from '../../../components/layout/site-frame';
import { RouteMessages } from '../../../i18n/server';
import { getPageInterface } from '../../../i18n/server';
import { pageMessages } from '../../../i18n/page-messages';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  return {
    title: pageMessages((await getPageInterface(locale)).messages, 'studioPage')?.title,
    robots: { index: false, follow: true },
  };
}
export default function CreationLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ locale: string }>;
}) {
  return (
    <RouteMessages scope="creation" params={params}>
      <SiteFrame standalone>{children}</SiteFrame>
    </RouteMessages>
  );
}
