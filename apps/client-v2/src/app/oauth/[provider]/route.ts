import { stageNextOAuthCallback } from '../../../modules/auth/server';

export async function GET(request: Request, context: { params: Promise<{ provider: string }> }) {
  const { provider } = await context.params;
  if (provider !== 'github' && provider !== 'google') {
    return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  }
  return new Response(null, {
    status: 303,
    headers: {
      Location: await stageNextOAuthCallback(request, provider),
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Robots-Tag': 'noindex, nofollow',
    },
  });
}
