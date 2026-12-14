import 'server-only';

import { ContentReadError } from '../lib/content/server';
import { getPublishedModel } from '../modules/models/server';
import { playgroundPublication } from '../modules/playground/server';

export async function readPlaygroundPublication(locale: string, slug: string, signal: AbortSignal) {
  try {
    return playgroundPublication(await getPublishedModel(locale, slug, signal));
  } catch (error) {
    if (error instanceof ContentReadError && error.reason === 'not-found') return null;
    throw error;
  }
}
