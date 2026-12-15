'use client';
import { fetchPageApi } from '../../../lib/page-language';

import { useConsoleErrorRecovery } from '../account';

import { useEffect, useRef, useState } from 'react';
import type { AuthError } from '../../auth';
import { isRecord, hasControlCharacters } from '../../../lib/validation';

function exportError(response: Response, value: unknown): AuthError {
  const { status } = response;
  const error = isRecord(value) && isRecord(value.error) ? value.error : null;
  if (status === 401) return { kind: 'unauthenticated' };
  if (status === 403)
    return { kind: error?.kind === 'forbidden' ? 'forbidden' : 'session-changed' };
  if (status === 429) {
    const retry = response.headers.get('retry-after');
    const seconds = retry && /^\d+$/.test(retry) ? Math.min(86400, Number(retry)) : undefined;
    return {
      kind: 'rate-limited',
      ...(seconds === undefined ? {} : { retryAfterSeconds: seconds }),
    };
  }
  return exportFailure(status, error);
}
function exportFailure(status: number, error: Record<string, unknown> | null): AuthError {
  if (status >= 500) {
    switch (error?.kind) {
      case 'timeout':
      case 'invalid-response':
      case 'configuration':
        return { kind: error.kind };
      default:
        return { kind: 'network' };
    }
  }
  if (error?.kind === 'validation') return { kind: 'validation' };
  const message =
    error && typeof error.message === 'string' && !hasControlCharacters(error.message)
      ? error.message.slice(0, 1024)
      : undefined;
  return { kind: 'business', message };
}
function saveFile(blob: Blob, filename = 'oneaster-requests.csv') {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    URL.revokeObjectURL(url);
  }
}
export function useUsageExport() {
  const controller = useRef<AbortController | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<AuthError | null>(null);
  useConsoleErrorRecovery(error);
  useEffect(
    () => () => {
      controller.current?.abort();
      controller.current = null;
    },
    [],
  );
  async function download(url: string, filename = 'oneaster-requests.csv', onSuccess?: () => void) {
    if (controller.current) return;
    const active = new AbortController();
    controller.current = active;
    setPending(true);
    setError(null);
    try {
      const response = await fetchPageApi(url, {
        signal: active.signal,
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (!response.ok) {
        const value: unknown = await response.json().catch(() => null);
        if (!active.signal.aborted) setError(exportError(response, value));
        return;
      }
      if (!response.headers.get('content-type')?.startsWith('text/csv')) {
        if (!active.signal.aborted) setError({ kind: 'invalid-response' });
        return;
      }
      const blob = await response.blob();
      if (!active.signal.aborted) {
        saveFile(blob, filename);
        onSuccess?.();
      }
    } catch {
      if (!active.signal.aborted) setError({ kind: 'network' });
    } finally {
      if (controller.current === active) controller.current = null;
      if (!active.signal.aborted) setPending(false);
    }
  }
  return { pending, error, download };
}
