import { handleHistory } from '../../../../handle-history';

interface Context {
  params: Promise<{ generationId: string; assetKey: string }>;
}

export async function GET(request: Request, context: Context) {
  return handleHistory(request, await context.params);
}

export async function HEAD(request: Request, context: Context) {
  return handleHistory(request, await context.params);
}
