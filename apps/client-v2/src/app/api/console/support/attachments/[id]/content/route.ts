import { runNextAuthenticatedRequest } from '../../../../../../../modules/auth/server';
import {
  readSupportAttachment,
  supportId,
  supportResponseHeaders,
  supportRouteFailure,
  supportRouteOwner,
  isSupportOwner,
} from '../../../../../../../modules/console/support/server';

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const owner = supportRouteOwner(request);
  if (!owner || !supportId.safeParse(id).success || new URL(request.url).search)
    return supportRouteFailure({ kind: 'validation' });
  const result = await runNextAuthenticatedRequest(
    (access) =>
      !isSupportOwner(owner, access.user)
        ? Promise.resolve({ ok: false as const, error: { kind: 'session-changed' as const } })
        : readSupportAttachment(
            { ...access, origin: request.headers.get('origin') ?? undefined },
            { id, signal: request.signal },
          ),
    true,
  );
  return result.ok
    ? new Response(new Uint8Array(result.data), {
        headers: {
          ...supportResponseHeaders,
          'Content-Type': 'image/png',
          'Content-Disposition': `attachment; filename="${id}.png"`,
        },
      })
    : supportRouteFailure(result.error);
}
