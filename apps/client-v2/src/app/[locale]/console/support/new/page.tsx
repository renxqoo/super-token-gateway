import { hasControlCharacters } from '../../../../../lib/validation';
import { parseSupportPageSearchParams } from '../../../../../modules/console/support/server';
import { supportPageMetadata, SupportRoute } from '../support-route.server';

function parseReferenceParam(value: string | string[] | undefined): string | null {
  const raw = Array.isArray(value) ? value[0] : value;
  const trimmed = raw?.trim() ?? '';
  if (!trimmed || trimmed.length > 191 || hasControlCharacters(trimmed)) return null;
  return trimmed;
}

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  return supportPageMetadata(locale, 'newTicket');
}

export default async function Page({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
} = {}) {
  const params = searchParams ? await searchParams : undefined;
  const taskId = parseReferenceParam(params?.taskId);
  const requestId = parseReferenceParam(params?.requestId);
  let initialContext;
  if (taskId) initialContext = { type: 'task' as const, id: taskId };
  else if (requestId) initialContext = { type: 'request' as const, id: requestId };
  const initialQuery = parseSupportPageSearchParams(params, 'user');
  return <SupportRoute create initialContext={initialContext} initialQuery={initialQuery} />;
}
