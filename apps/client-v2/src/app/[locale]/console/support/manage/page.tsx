import { parseSupportPageSearchParams } from '../../../../../modules/console/support/server';
import { supportPageMetadata, SupportRoute } from '../support-route.server';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  return supportPageMetadata(locale, 'manageTickets');
}

export default async function Page({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
} = {}) {
  const params = searchParams ? await searchParams : undefined;
  const initialQuery = parseSupportPageSearchParams(params, 'admin');
  return <SupportRoute mode="admin" initialQuery={initialQuery} />;
}
