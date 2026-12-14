import { coreErrorSourceHeader, recoveryStatusHeader } from './contract';
import { failureMessage } from './media-request';

export interface ChatFeedback {
  kind: 'status' | 'error';
  message: ReturnType<typeof failureMessage> | 'stopped' | 'contextBudget' | 'budgetUnavailable';
}

export function chatResponseFeedback(response: Response): ChatFeedback {
  const code = response.headers.get('X-OneAster-Playground-Error');
  const { status, headers } = response;
  if (headers.get(coreErrorSourceHeader) === 'core')
    return { kind: 'error', message: status === 409 ? 'failed' : failureMessage(status, code) };
  if (headers.get(recoveryStatusHeader) === 'failed') return { kind: 'error', message: 'failed' };
  const message =
    code !== null || [400, 401, 403, 413, 415].includes(status)
      ? failureMessage(status, code)
      : 'uncertain';
  return { kind: 'status', message: message === 'failed' ? 'uncertain' : message };
}
