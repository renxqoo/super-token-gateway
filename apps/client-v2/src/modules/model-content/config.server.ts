import 'server-only';
import { readContentOrigin, parseContentOrigin } from '../../lib/content/server';

export function readModelPreviewConfig() {
  const cmsOrigin = readContentOrigin();
  const appOrigin = parseContentOrigin(process.env.ONEASTER_APP_ORIGIN);
  if (!cmsOrigin || !appOrigin) throw new Error('Content preview configuration is incomplete');
  if (process.env.NODE_ENV === 'production' && !appOrigin.startsWith('https:'))
    throw new Error('Content preview requires an HTTPS app origin');
  return { cmsOrigin, appOrigin };
}
