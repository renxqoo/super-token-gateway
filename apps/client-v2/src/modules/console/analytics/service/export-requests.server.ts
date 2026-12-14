import { createDeadline } from '../../../../lib/async';
import 'server-only';
import { gatewayURL } from '../../../../lib/gateway-url';
import type { AuthResult } from '../../../auth';
import {
  createConsoleRequest,
  parseConsoleResponse,
  readConsoleAccountContext,
  readLimitedBody,
  type ConsoleAccess,
} from '../../service/server';
import { validateAnalyticsQuery } from '../core-analytics-query';
import type { AnalyticsQuery } from '../core-analytics-contract';
import { DEFAULT_LOCALE } from '../../../../i18n/locale-registry';

export interface UsageExport {
  bytes: Uint8Array;
  headers: Record<string, string>;
}

function buildExportResult(response: Response, bytes: Uint8Array): AuthResult<UsageExport> {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const rowCount = Math.max(0, text.trim().split('\n').length - 1);
  return {
    ok: true,
    data: {
      bytes,
      headers: {
        'content-type': response.headers.get('content-type') ?? 'text/csv; charset=utf-8',
        'content-disposition': 'attachment; filename="oneaster-logs.csv"',
        'x-oneaster-export-rows': String(rowCount),
      },
    },
  };
}

export async function exportRequests(
  access: ConsoleAccess,
  query: AnalyticsQuery,
  fetcher: typeof globalThis.fetch = globalThis.fetch,
): Promise<AuthResult<UsageExport>> {
  const validated = validateAnalyticsQuery(query);
  if (!validated.ok) return validated;
  const ctx = await readConsoleAccountContext(createConsoleRequest(access, fetcher));
  if (!ctx.ok) return ctx;
  const url = gatewayURL(
    access.upstreamUrl,
    `/api/v1/billing-accounts/${ctx.data.personalBillingAccountId}/export`,
  );
  url.searchParams.set('type', 'charges');
  url.searchParams.set('from', validated.data.from);
  url.searchParams.set('to', validated.data.to);
  if (validated.data.model) url.searchParams.set('model', validated.data.model);
  const lifetime = createDeadline(access.timeoutMs, { signal: access.signal });
  try {
    lifetime.signal.throwIfAborted();
    const response = await fetcher(url, {
      headers: {
        Accept: 'text/csv',
        'Accept-Language': access.locale ?? DEFAULT_LOCALE,
        Authorization: `Bearer ${access.accessToken}`,
      },
      cache: 'no-store',
      redirect: 'manual',
      signal: lifetime.signal,
    });
    if (!response.ok) {
      const error = await parseConsoleResponse(response, lifetime.signal);
      lifetime.signal.throwIfAborted();
      return error.ok ? { ok: false, error: { kind: 'invalid-response' } } : error;
    }
    const bytes = await readLimitedBody(response, 8_388_608, lifetime.signal);
    lifetime.signal.throwIfAborted();
    return bytes
      ? buildExportResult(response, bytes)
      : { ok: false, error: { kind: 'invalid-response' } };
  } catch {
    if (access.signal?.aborted) return { ok: false, error: { kind: 'aborted' } };
    return { ok: false, error: { kind: lifetime.signal.aborted ? 'timeout' : 'network' } };
  } finally {
    lifetime.dispose();
  }
}
