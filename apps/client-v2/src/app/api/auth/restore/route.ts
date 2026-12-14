import { restoreAuthSessionResponse } from '../../../../modules/auth/server';

export function POST(request: Request) {
  return restoreAuthSessionResponse(request);
}
