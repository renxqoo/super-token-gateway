import { getAnnouncements } from '../../../modules/announcements/server';

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const locale = query.get('locale');
  if (
    !locale ||
    [...query.keys()].some((key) => key !== 'locale') ||
    query.getAll('locale').length !== 1
  )
    return failure(400);
  try {
    if (Intl.getCanonicalLocales(locale)[0] !== locale) return failure(400);
  } catch {
    return failure(400);
  }
  try {
    return Response.json(await getAnnouncements(locale, request.signal), {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch {
    return failure(503);
  }
}

function failure(status: number) {
  return Response.json(
    { error: 'announcements_unavailable' },
    {
      status,
      headers: { 'Cache-Control': 'no-store' },
    },
  );
}
