import { sendRegistrationCodeResponse } from '../../../../../modules/auth/server';

export function POST(request: Request) {
  return sendRegistrationCodeResponse(request);
}
