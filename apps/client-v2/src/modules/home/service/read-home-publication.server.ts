import 'server-only';
import { cache } from 'react';
import { readPublicEnvelope } from '../../../lib/content/server';

export const readHomePublication = cache((locale: string) =>
  readPublicEnvelope('/v1/public/home', { locale }),
);
