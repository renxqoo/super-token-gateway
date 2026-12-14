import { parseSupportPageSearchParams } from '../../../../../../modules/console/support/server';
import { supportPageMetadata, SupportRoute } from '../../support-route.server';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  return supportPageMetadata(locale, 'manageTickets');
}

export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id } = await params;
  const initialQuery = parseSupportPageSearchParams(await searchParams, 'admin');
  return <SupportRoute initialQuery={initialQuery} mode="admin" id={id} />;
}
