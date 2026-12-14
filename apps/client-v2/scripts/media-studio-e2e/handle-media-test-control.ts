import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AuthTestState } from '../auth-e2e/auth-test-types';
import { readAuthTestJson } from '../auth-e2e/read-auth-test-json';
import { mediaGenerationState, type MediaTestState } from './media-generation-state';
import { releaseMediaResponses } from './hold-media-response';

export async function handleMediaTestControl(
  request: IncomingMessage,
  response: ServerResponse,
  auth: AuthTestState,
) {
  const input = await readAuthTestJson(request);
  const account = typeof input?.username === 'string' ? auth.accounts.get(input.username) : null;
  response.setHeader('Content-Type', 'application/json');
  response.setHeader('Cache-Control', 'no-store');
  if (!account || input?.password !== account.password) {
    response.writeHead(403).end('{}');
    return;
  }
  const state = mediaGenerationState(account.username);
  if (typeof input.cameraFixed === 'boolean') state.cameraFixed = input.cameraFixed;
  if (typeof input.imageEditing === 'boolean') state.imageEditing = input.imageEditing;
  if (typeof input.capabilityAvailable === 'boolean')
    state.capabilityAvailable = input.capabilityAvailable;
  if (isMode(input.mode)) state.mode = input.mode;
  if (Number.isInteger(input.errorStatus) && typeof input.errorStatus === 'number')
    state.errorStatus = input.errorStatus;
  if (typeof input.errorCode === 'string') state.errorCode = input.errorCode;
  if (input.release === true) releaseMediaResponses(state);
  response.end(
    JSON.stringify({
      ...state,
      ownerId: account.id,
      issuer: '018ff0de-cfea-40f0-9000-000000000001',
    }),
  );
}

function isMode(value: unknown): value is MediaTestState['mode'] {
  return (
    value === 'normal' ||
    value === 'disconnect' ||
    value === 'unrecorded' ||
    value === 'queued' ||
    value === 'unknown' ||
    value === 'failed' ||
    value === 'hold'
  );
}
