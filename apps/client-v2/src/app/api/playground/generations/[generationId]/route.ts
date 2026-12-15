import { handleHistory } from '../handle-history';

export async function GET(
  request: Request,
  context: { params: Promise<{ generationId: string }> },
) {
  return handleHistory(request, await context.params);
}
