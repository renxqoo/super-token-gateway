import { ContentReadError, readContentJson } from '../../../lib/content/server';

export async function GET(request: Request): Promise<Response> {
  try {
    await readContentJson(
      '/v1/public/interface',
      {},
      AbortSignal.any([request.signal, AbortSignal.timeout(3000)]),
    );
    return readyResponse(true);
  } catch (error) {
    if (error instanceof ContentReadError && request.signal.aborted) throw error;
    return readyResponse(false);
  }
}

function readyResponse(ready: boolean): Response {
  return Response.json(
    { ready },
    { status: ready ? 200 : 503, headers: { 'Cache-Control': 'no-store' } },
  );
}
