import 'server-only';
import { APICallError } from 'ai';
import { classifyUpstreamFailure } from './upstream-error.server';
import type { SettingField } from '../contract';
import type { HistoryErrorCode } from '../history-contract';

interface ErrorMetadata {
  retryAfterSeconds?: number;
  contentRange?: string;
}

export class PlaygroundError extends Error {
  readonly field?: SettingField;
  readonly retryAfterSeconds?: number;
  readonly contentRange?: string;
  constructor(
    readonly status: number,
    readonly code?:
      | 'balance'
      | 'keyQuota'
      | 'refresh'
      | 'modelChanged'
      | 'unavailable'
      | 'preflight'
      | 'invalid'
      | HistoryErrorCode,
    metadata?: SettingField | ErrorMetadata,
  ) {
    super('Playground request failed');
    if (typeof metadata === 'string') this.field = metadata;
    else {
      this.retryAfterSeconds = metadata?.retryAfterSeconds;
      this.contentRange = metadata?.contentRange;
    }
  }
}

export function rejectRequest(
  status = 400,
  code?: PlaygroundError['code'],
  field?: SettingField,
): never {
  throw new PlaygroundError(status, code, field);
}

export function errorStatus(error: unknown) {
  if (error instanceof PlaygroundError) return safeStatus(error.status);
  if (APICallError.isInstance(error))
    return classifyUpstreamFailure(safeStatus(error.statusCode), error.responseBody).status;
  return 502;
}

function safeStatus(status: number | undefined) {
  return typeof status === 'number' && Number.isInteger(status) && status >= 400 && status <= 599
    ? status
    : 502;
}

export function errorCode(error: unknown) {
  let code: PlaygroundError['code'];
  if (error instanceof PlaygroundError) ({ code } = error);
  else if (APICallError.isInstance(error))
    ({ code } = classifyUpstreamFailure(safeStatus(error.statusCode), error.responseBody));
  return code;
}

export function errorField(error: unknown) {
  return error instanceof PlaygroundError ? error.field : undefined;
}

export function errorRetryAfterSeconds(error: unknown) {
  return error instanceof PlaygroundError ? error.retryAfterSeconds : undefined;
}

export function errorContentRange(error: unknown) {
  return error instanceof PlaygroundError ? error.contentRange : undefined;
}
