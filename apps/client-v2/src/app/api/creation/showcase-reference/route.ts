import { creationShowcaseResponse } from '../../../../modules/playground/server';
export const runtime = 'nodejs';
export function GET(request: Request) {
  return creationShowcaseResponse(request, true);
}
