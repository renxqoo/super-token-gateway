import 'server-only';

export {
  stageNextGitHubCallback,
  stageNextOAuthCallback,
  hasNextGitHubPasswordProof,
  readNextGitHubLoginChallenge,
  readNextAuthSnapshot,
  readNextAccountProfile,
  readNextActiveSessions,
  readNextAuthStatus,
  runNextAuthAction,
  runNextAuthenticatedRequest,
} from './service/next-auth-adapters.server';
export type { AuthenticatedAccess } from './service/auth-server-types';

export { readAuthConfig } from './service/read-auth-config.server';
export { readAuthShowcaseRates } from './service/read-auth-showcase.server';
export { sendRegistrationCodeResponse } from './service/registration-email-code-route.server';
export { readAuthSiteStatusResponse } from './service/auth-site-status-route.server';
export { restoreAuthSessionResponse } from './service/auth-restore-route.server';
