import { cookies } from 'next/headers';
import { PREVIEW_COOKIE, readPreviewMedia } from '../../../../../modules/model-content/server';

export async function GET(
  request: Request,
  { params }: { params: Promise<{ bindingId: string }> },
) {
  const { bindingId } = await params;
  const grant = (await cookies()).get(PREVIEW_COOKIE)?.value ?? '';
  return readPreviewMedia(request, bindingId, grant);
}

export const HEAD = GET;
