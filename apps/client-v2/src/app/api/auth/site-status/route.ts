import { readAuthSiteStatusResponse } from '../../../../modules/auth/server';

export function GET(request: Request) {
  return readAuthSiteStatusResponse(request);
}
