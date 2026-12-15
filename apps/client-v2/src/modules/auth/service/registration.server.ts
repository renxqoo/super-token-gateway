import 'server-only';
import { registrationOutcome, type AuthRegistrationInput, type AuthResult } from '../auth-contract';
import {
  passwordRegistrationEnabled,
  registrationChangedError,
  registrationModeError,
} from '../registration-policy';
import { readEmailVerification, readRegistrationEmail } from '../registration-validation';
import type { AuthApi } from './create-auth-api.server';
import { validateAuthInput } from './validate-auth-input.server';

type Verify = (token: unknown, action: 'register') => Promise<AuthResult<null>>;

export function createRegistrationOperations(api: AuthApi, verify: Verify) {
  return {
    async register(input: AuthRegistrationInput): Promise<AuthResult<null>> {
      const status = await api.getStatus();
      if (!status.ok) return status;
      if (!passwordRegistrationEnabled(status.data))
        return { ok: false, error: { kind: 'unsupported' } };
      const fields = validateAuthInput(input, 'register');
      if (!fields.ok) return fields;
      const modeError = registrationModeError(status.data, input.emailVerification);
      if (modeError) return { ok: false, error: modeError };
      const verification = status.data.emailVerificationRequired
        ? readEmailVerification(input.emailVerification)
        : ({ ok: true, data: undefined } as const);
      if (!verification.ok) return verification;
      const turnstile = await verify(fields.data.turnstileToken, 'register');
      return turnstile.ok
        ? api.register({ ...fields.data, emailVerification: verification.data })
        : turnstile;
    },
    async sendRegistrationCode(input: unknown, signal?: AbortSignal): Promise<AuthResult<null>> {
      const email = readRegistrationEmail(input);
      if (!email) return { ok: false, error: { kind: 'validation', field: 'email' } };
      const status = await api.getStatus(signal);
      if (!status.ok)
        return {
          ok: false,
          error: { ...status.error, upstreamCode: registrationOutcome.sendNotStarted },
        };
      if (!passwordRegistrationEnabled(status.data) || !status.data.emailVerificationRequired) {
        return { ok: false, error: registrationChangedError };
      }
      return api.sendRegistrationCode(email, signal);
    },
  };
}
