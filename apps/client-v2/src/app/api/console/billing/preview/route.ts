import {
  consoleReadFailure,
  readLimitedBody,
  runConsoleReadRoute,
} from '../../../../../modules/console/service/server';
import { createTopupPreviewService } from '../../../../../modules/console/billing/server';
import { isRecord } from '../../../../../lib/validation';
import { isPayCurrency } from '../../../../../modules/console/billing';

export async function POST(request: Request) {
  if (new URL(request.url).search) return consoleReadFailure({ kind: 'validation' });
  return runConsoleReadRoute(
    request,
    async (read) => {
      if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') ?? ''))
        return { ok: false, error: { kind: 'validation' } };
      const bytes = await readLimitedBody(
        new Response(request.body, { headers: request.headers }),
        1024,
        request.signal,
      );
      let input: unknown;
      try {
        const text = bytes ? new TextDecoder('utf-8', { fatal: true }).decode(bytes) : '';
        const names = [...text.matchAll(/"(?:[^"\\]|\\.)*"\s*:/g)].map(
          ([key]) => JSON.parse(key.slice(0, key.lastIndexOf(':')).trim()) as unknown,
        );
        if (![3, 4].includes(names.length) || new Set(names).size !== names.length)
          return { ok: false, error: { kind: 'validation' } };
        input = JSON.parse(text);
      } catch {
        return { ok: false, error: { kind: 'validation' } };
      }
      if (
        !isRecord(input) ||
        Object.keys(input).some(
          (key) => !['amountUsdCents', 'payCurrency', 'providers', 'wechat'].includes(key),
        ) ||
        typeof input.amountUsdCents !== 'string' ||
        !/^[1-9]\d*$/.test(input.amountUsdCents) ||
        !isPayCurrency(input.payCurrency) ||
        !Array.isArray(input.providers) ||
        input.providers.length !== 1 ||
        !['stripe', 'nowpayments'].includes(input.providers[0])
      )
        return { ok: false, error: { kind: 'validation' } };
      return createTopupPreviewService(read).preview(input);
    },
    { requireOrigin: true },
  );
}
