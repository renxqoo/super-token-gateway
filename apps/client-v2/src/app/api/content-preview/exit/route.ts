import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { parseContentOrigin } from '../../../../lib/content/server';
import {
  PREVIEW_COOKIE,
  MODEL_PREVIEW_HEADERS,
  modelPreviewCookieOptions,
  revokePreviewGrant,
  validPreviewGrant,
} from '../../../../modules/model-content/server';
import { requestLanguage } from '../../../../lib/request-language.server';

export async function POST(request: Request) {
  let origin: string | null;
  try {
    origin = parseContentOrigin(process.env.ONEASTER_APP_ORIGIN);
  } catch {
    origin = null;
  }
  if (!origin || request.headers.get('origin') !== origin)
    return NextResponse.json(
      { error: 'invalid_origin' },
      { status: 403, headers: MODEL_PREVIEW_HEADERS },
    );
  const grant = (await cookies()).get(PREVIEW_COOKIE)?.value;
  let status = 200;
  let revoked = false;
  if (validPreviewGrant(grant)) {
    try {
      await revokePreviewGrant(grant, requestLanguage(request.headers));
      revoked = true;
    } catch {
      status = 503;
    }
  }
  const response = NextResponse.json(
    {
      exited: true,
      revoked,
      ...(status === 503 ? { error: 'preview_revocation_unconfirmed' } : {}),
    },
    { status, headers: MODEL_PREVIEW_HEADERS },
  );
  response.cookies.set(PREVIEW_COOKIE, '', modelPreviewCookieOptions(origin, 0));
  return response;
}
