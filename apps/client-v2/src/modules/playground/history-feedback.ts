import { HistoryReadError } from './history-client';
import type { GenerationSummary } from './history-contract';

export function historyStatusKey(status: GenerationSummary['status']) {
  return (
    {
      queued: 'historyQueued',
      running: 'historyRunning',
      succeeded: 'historySucceeded',
      failed: 'historyGenerationFailed',
      unknown: 'historyUnknown',
    } as const
  )[status];
}
export function historyErrorMessage(error: unknown) {
  if (error instanceof HistoryReadError) {
    if (error.status === 401 || error.kind === 'session-changed') return 'signInAgain';
    if (error.status === 403) return 'denied';
    if (error.code === 'generation_not_found' || error.code === 'generation_asset_not_found')
      return 'historyAssetUnavailable';
    if (error.code === 'generation_not_ready') return 'generating';
    if (error.status === 410) return 'historyExpired';
    if (error.status === 429) return 'limited';
    if ([404, 405, 501, 502, 503, 504].includes(error.status)) return 'mediaHistoryUnavailable';
  }
  return 'historyFailed';
}
