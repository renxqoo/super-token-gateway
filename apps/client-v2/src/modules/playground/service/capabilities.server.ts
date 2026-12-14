import 'server-only';

import { z } from 'zod';
import type { AuthenticatedAccess } from '../../auth/server';
import { allowsOperation, type PlaygroundPublication } from '../publication';
import { operations } from '../contract';
import { createCore } from './core.server';
import { rejectRequest } from './errors.server';
import { projectAudioCapabilities, projectVisualCapabilities } from './catalog.server';

const target = z.strictObject({
  locale: z
    .string()
    .min(2)
    .max(100)
    .regex(/^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/),
  modelSlug: z
    .string()
    .max(120)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  expectedModelId: z
    .string()
    .min(1)
    .max(255)
    .regex(/^[A-Za-z0-9][A-Za-z0-9_.:+/-]*$/)
    .refine((value) => value.split('/').every((part) => part && part !== '.' && part !== '..')),
});

export async function readPlaygroundCapabilities(
  request: Request,
  access: AuthenticatedAccess,
  dependencies: {
    headers: Headers;
    readPublication: (
      locale: string,
      slug: string,
      signal: AbortSignal,
    ) => Promise<PlaygroundPublication | null>;
  },
) {
  const { locale, modelSlug, expectedModelId } = capabilityTarget(request);
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(15_000)]);
  const publication = await dependencies.readPublication(locale, modelSlug, signal);
  if (!publication) rejectRequest(422, 'unavailable');
  if (publication.modelId !== expectedModelId) rejectRequest(409, 'modelChanged');
  const core = createCore(access, signal);
  const catalog = await core.catalog(expectedModelId);
  const visual = projectVisualCapabilities(catalog.entry, expectedModelId, 'video');
  const supportsLastFrame =
    visual?.kind === 'video' &&
    visual.supportsLastFrame === true &&
    Boolean(visual?.references) &&
    allowsOperation(publication, operations.animate);
  const allowedAudio = projectAudioCapabilities(catalog.entry);
  const audio = (allowedAudio?.operations ?? []).filter(
    (operation) => operation === 'speech' || operation === 'music',
  );
  const audioOperations = audio.filter((operation) =>
    allowsOperation(publication, operation === 'speech' ? operations.speech : operations.music),
  );
  return Response.json(
    {
      model: expectedModelId,
      supports_last_frame: supportsLastFrame,
      audio_operations: audioOperations,
    },
    { headers: dependencies.headers },
  );
}

function capabilityTarget(request: Request) {
  const query = new URL(request.url).searchParams;
  if ([...query.keys()].some((name) => query.getAll(name).length !== 1)) rejectRequest(400);
  const parsed = target.safeParse(Object.fromEntries(query));
  if (!parsed.success) rejectRequest(400);
  return parsed.data;
}
