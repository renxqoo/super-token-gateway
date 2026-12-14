import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AuthTestAccount } from '../auth-e2e/auth-test-types';
import { respondAuthTest } from '../auth-e2e/respond-auth-test';
import { mediaMp3 } from './minimax-media-fixtures';
import { mediaFixtureTasks, mediaPng } from './media-studio-fixtures';
import { dispatchMediaGeneration } from './dispatch-media-generation';
import { mediaGenerationState, mediaTaskValue } from './media-generation-state';

export async function dispatchMediaStudioUpstream(
  request: IncomingMessage,
  response: ServerResponse,
  account: AuthTestAccount,
): Promise<boolean> {
  if (await dispatchMediaGeneration(request, response, account)) return true;
  const url = new URL(request.url ?? '/', 'https://localhost');
  if (request.method !== 'GET') return false;
  if (url.pathname === '/core/v1/tasks') {
    history(response, url, account);
    return true;
  }
  const match = /^\/core\/v1\/tasks\/([a-f0-9-]+)(\/content)?$/.exec(url.pathname);
  if (!match) return false;
  const state = mediaGenerationState(account.username);
  const created = state.tasks.find((item) => item.id === match[1]);
  if (created && !match[2]) {
    created.reads++;
    state.detailReads.push(created.id);
  }
  const task = created
    ? mediaTaskValue(account.id, created, state)
    : mediaFixtureTasks(account.id).find((item) => item.id === match[1]);
  if (!task) {
    respondAuthTest(response, null, 404);
    return true;
  }
  if (!match[2]) respondAuthTest(response, task);
  else if (!canReadContent(task)) respondAuthTest(response, null, 409);
  else {
    const content = task.kind === 'music' ? mediaMp3 : mediaPng;
    response.writeHead(200, {
      'Content-Type': task.kind === 'music' ? 'audio/mpeg' : 'image/png',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Length': String(content.byteLength),
    });
    response.end(content);
  }
  return true;
}

function history(response: ServerResponse, url: URL, account: AuthTestAccount) {
  const page = Number(url.searchParams.get('page') ?? 1);
  const size = Number(url.searchParams.get('size') ?? 10);
  const entries = Array.from(url.searchParams.keys());
  if (
    entries.some((key) => !['kind', 'model', 'page', 'size'].includes(key)) ||
    new Set(entries).size !== entries.length ||
    !Number.isSafeInteger(page) ||
    page < 1 ||
    page > 100000 ||
    !Number.isSafeInteger(size) ||
    size < 1 ||
    size > 100 ||
    !['image', 'video', 'music', 'asr'].includes(url.searchParams.get('kind') ?? '')
  ) {
    respondAuthTest(response, null, 400);
    return;
  }
  const state = mediaGenerationState(account.username);
  const tasks = [
    ...state.tasks.map((task) => mediaTaskValue(account.id, task, state)),
    ...mediaFixtureTasks(account.id),
  ].filter(
    (task) =>
      task.kind === url.searchParams.get('kind') && task.model === url.searchParams.get('model'),
  );
  respondAuthTest(response, {
    page,
    size,
    total: String(tasks.length),
    items: tasks.slice((page - 1) * size, page * size),
  });
}

function canReadContent(task: {
  state: string;
  billing_state: string;
  artifact_available: boolean;
  kind: string;
}): boolean {
  return (
    task.state === 'success' &&
    task.billing_state === 'settled' &&
    task.artifact_available &&
    (task.kind === 'image' || task.kind === 'music')
  );
}
