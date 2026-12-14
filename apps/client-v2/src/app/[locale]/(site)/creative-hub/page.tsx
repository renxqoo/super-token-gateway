import { getPageInterface } from '../../../../i18n/server';
import { pageMessages } from '../../../../i18n/page-messages';
import { RouteMessages } from '../../../../i18n/server';
import { CreativeHub } from '../../../../modules/creation/creative-hub';
import { readCreativeHub } from '../../../../modules/creation/server';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  return {
    title: pageMessages((await getPageInterface(locale)).messages, 'creativeHub')?.title,
    robots: { index: false, follow: true },
  };
}

export default async function HubPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const data = await readCreativeHub(locale);
  return (
    <RouteMessages scope="creation" params={params}>
      <CreativeHub data={data} />
    </RouteMessages>
  );
}
