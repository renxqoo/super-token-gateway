import type { AuthRegistrationInput, AuthResult } from '../auth-contract';

export interface AuthScreenActions {
  registerAuthAction: (input: AuthRegistrationInput) => Promise<AuthResult<null>>;
}
