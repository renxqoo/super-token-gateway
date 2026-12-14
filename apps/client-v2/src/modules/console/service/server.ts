import 'server-only';
import { headers } from 'next/headers';
import { isRecord } from '../../../lib/validation';
import type { AuthResult } from '../../auth';
import { runNextAuthenticatedRequest } from '../../auth/server';
import { createConsoleRequest } from './create-console-request.server';
import type { ConsoleRequest } from './console-contract';
import { requestLanguage } from '../../../lib/request-language.server';

export type {
  ConsoleEndpoint,
  ConsoleOwner,
  ConsoleRequest,
  ConsoleRequestInput,
} from './console-contract';
export {
  createConsoleRequest,
  parseConsoleResponse,
  readLimitedBody,
} from './create-console-request.server';
export type { ConsoleAccess } from './create-console-request.server';

export async function runConsoleQuery<T>(
  operation: (request: ConsoleRequest) => Promise<AuthResult<T>>,
  mutation = false,
  owner?: unknown,
): Promise<AuthResult<T>> {
  const requestHeaders = await headers();
  const origin = requestHeaders.get('origin') ?? undefined;
  const locale = requestLanguage(requestHeaders);
  return runNextAuthenticatedRequest(
    (access) =>
      owner !== undefined &&
      (!isRecord(owner) || access.user.id !== owner.id || access.user.issuer !== owner.issuer)
        ? Promise.resolve({ ok: false, error: { kind: 'session-changed' } })
        : operation(createConsoleRequest({ ...access, origin, locale })),
    mutation,
  );
}

export {
  runConsoleReadRoute,
  consoleReadFailure,
  consoleRouteOwner,
  consoleReadResponseHeaders,
} from './console-read-route.server';

export { creditsToMicro, microToCredits, gatewayInteger } from './gateway-values';
export { selectConsoleReadRejection } from './console-read-rejection.server';
export {
  readConsoleAccountContext,
  type ConsoleAccountContext,
  type ConsoleOrgSummary,
} from './personal-context.server';
export {
  readAlertsSnapshot,
  createAlertRule,
  updateAlertRule,
  deleteAlertRule,
  testAlertRule,
  readAccountPreferences,
  updateAccountPreferences,
  type AlertRuleKind,
  type AlertRuleSummary,
  type AlertDeliverySummary,
  type AlertsSnapshot,
  type ProviderSortPreference,
  type AccountPreferencesSnapshot,
} from './alerts-preferences.server';
