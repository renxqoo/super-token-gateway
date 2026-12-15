import { runNextAuthenticatedRequest } from '../../../../../modules/auth/server';
import { readLimitedBody } from '../../../../../modules/console/service/server';
import {
  uploadSupportAttachment,
  supportResponseHeaders,
  supportRouteFailure,
  supportRouteOwner,
  isSupportOwner,
} from '../../../../../modules/console/support/server';

export async function POST(request: Request) {
  const owner = supportRouteOwner(request);
  const mime = request.headers.get('content-type') ?? '';
  if (
    !owner ||
    new URL(request.url).search ||
    !['image/png', 'image/jpeg', 'image/webp'].includes(mime)
  )
    return supportRouteFailure({ kind: 'validation', upstreamCode: 'support_invalid_image' });
  const result = await runNextAuthenticatedRequest(async (access) => {
    if (!isSupportOwner(owner, access.user))
      return { ok: false, error: { kind: 'session-changed' } };
    const bytes = await readLimitedBody(
      new Response(request.body, { headers: request.headers }),
      5242880,
      AbortSignal.any([request.signal, AbortSignal.timeout(access.timeoutMs)]),
    );
    if (!bytes?.length)
      return {
        ok: false,
        error: { kind: 'validation', httpStatus: 413, upstreamCode: 'support_invalid_image' },
      };
    return uploadSupportAttachment(
      { ...access, origin: request.headers.get('origin') ?? undefined },
      { bytes, mime, signal: request.signal },
    );
  }, true);
  return result.ok
    ? Response.json(result, { status: 201, headers: supportResponseHeaders })
    : supportRouteFailure(result.error);
}
