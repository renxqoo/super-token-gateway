import { notFound, redirect } from 'next/navigation';
import { CreationScreen } from '../../../modules/creation/creation-screen';
import { readCreation, readCreationQuery } from '../../../modules/creation/server';
import { ContentReadError } from '../../../lib/content/server';
import { ContentEmpty } from '../../../components/content/content-empty';
import { localizedPath } from '../../../lib/localized-path';
import type { StudioRoute } from '../../../modules/creation';

export interface StudioPageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export async function StudioPage({
  params,
  searchParams,
  route,
}: StudioPageProps & { route: StudioRoute }) {
  const [{ locale }, query] = await Promise.all([params, searchParams]);
  if (route === '/create' && Object.keys(query).length === 0)
    redirect(localizedPath(locale, '/creative-hub'));
  const data = await readPage(locale, query);
  return data ? <CreationScreen data={{ ...data, route }} /> : <ContentEmpty page />;
}

async function readPage(locale: string, params: Record<string, string | string[] | undefined>) {
  try {
    const query = readCreationQuery(params);
    return await readCreation(locale, query);
  } catch (error) {
    if (!(error instanceof ContentReadError)) throw error;
    if (error.reason === 'not-found' || error.reason === 'rejected') notFound();
    return null;
  }
}
