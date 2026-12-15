import { randomBytes } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import type { AuthTestState } from './auth-test-types';
import { respondAuthTest } from './respond-auth-test';

export const registrationEmailTestAgent = 'oneaster-registration-email-test';

export function dispatchRegistrationEmail(
  response: ServerResponse,
  state: AuthTestState,
  email: string | null,
) {
  if (!email || !email.endsWith('@example.test')) return respondAuthTest(response, null, 400);
  state.registrationCodes.set(email, `a${randomBytes(3).toString('hex').slice(0, 5)}`);
  respondAuthTest(response);
}

export function readVerifiedRegistrationEmail(
  state: AuthTestState,
  input: Record<string, unknown>,
) {
  const { email, verification_code: code } = input;
  return typeof email === 'string' &&
    typeof code === 'string' &&
    state.registrationCodes.get(email) === code
    ? email
    : null;
}
