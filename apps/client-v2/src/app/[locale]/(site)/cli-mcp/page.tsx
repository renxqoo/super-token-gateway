import { getPageInterface, RouteMessages } from '../../../../i18n/server';
import { pageMessages } from '../../../../i18n/page-messages';
import { ContentEmpty } from '../../../../components/content/content-empty';
import { readPublicLocale } from '../published-pages';
import type { Metadata } from 'next';
import { CliMcpPage } from '../../../../modules/ecosystem';

export async function generateMetadata(): Promise<Metadata> {
  const locale = await readPublicLocale();
  const copy = pageMessages((await getPageInterface(locale)).messages, 'cliMcp');
  return copy
    ? {
        title: copy.title.replace(/<\/?accent>/g, ''),
        description: copy.intro.replace(/<\/?code>/g, ''),
      }
    : { robots: { index: false, follow: false } };
}

export default async function CliMcpRoute() {
  const locale = await readPublicLocale();
  if (!pageMessages((await getPageInterface(locale)).messages, 'cliMcp'))
    return <ContentEmpty page />;
  return (
    <RouteMessages params={Promise.resolve({ locale })} scope="cliMcp">
      <CliMcpPage />
    </RouteMessages>
  );
}
