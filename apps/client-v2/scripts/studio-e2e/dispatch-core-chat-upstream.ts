import type { IncomingMessage, ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import type { AuthTestAccount } from '../auth-e2e/auth-test-types';
import { readAuthTestJson } from '../auth-e2e/read-auth-test-json';
import { respondAuthTest } from '../auth-e2e/respond-auth-test';
import { readConsoleTestKeys } from '../console-e2e/dispatch-console-upstream';

interface CoreChatReceipt {
  id: string;
  keyId: string;
  model: string;
  state: 'forwarding' | 'completed' | 'unknown';
  createdAt: string;
}
const rejected = new WeakMap<AuthTestAccount, Set<string>>();
const receipts = new WeakMap<AuthTestAccount, Map<string, CoreChatReceipt>>();
export const coreChatTestServiceToken = 'e2e-core-service-token-test';

function accountReceipts(account: AuthTestAccount) {
  let rows = receipts.get(account);
  if (!rows) {
    rows = new Map();
    receipts.set(account, rows);
  }
  return rows;
}
function chunk(response: ServerResponse, text: string, finish: string | null = null) {
  response.write(
    `data: ${JSON.stringify({ id: 'fixture-chat', choices: [{ index: 0, delta: { content: text }, finish_reason: finish }] })}\n\n`,
  );
}

function readReceipt(
  response: ServerResponse,
  receipt: CoreChatReceipt | undefined,
  keyId: string,
) {
  if (!receipt || receipt.keyId !== keyId) return respondAuthTest(response, null, 404);
  respondAuthTest(response, {
    id: receipt.id,
    model: receipt.model,
    state: receipt.state,
    billing_state: receipt.state === 'completed' ? 'settled' : 'reserved',
    reservation_micro: '20000',
    charge_micro: receipt.state === 'completed' ? '12345' : null,
    prompt_tokens: receipt.state === 'completed' ? '12' : null,
    completion_tokens: receipt.state === 'completed' ? '34' : null,
    created_at: receipt.createdAt,
    updated_at: new Date().toISOString(),
  });
}
function streamReply(response: ServerResponse, receipt: CoreChatReceipt, prompt: string) {
  response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
  if (prompt.includes('[studio-empty]')) {
    receipt.state = 'completed';
    chunk(response, '', 'stop');
    response.end('data: [DONE]\n\n');
    return;
  }
  chunk(response, '你好，');
  const timer = setTimeout(
    () => {
      if (prompt.includes('[studio-unknown]')) {
        receipt.state = 'unknown';
        response.end();
        return;
      }
      receipt.state = 'completed';
      chunk(
        response,
        `这是流式回复：${prompt}`,
        prompt.includes('[studio-length]') ? 'length' : 'stop',
      );
      response.end('data: [DONE]\n\n');
    },
    prompt.includes('[studio-hold]') ? 60000 : 1200,
  );
  let lines = 0;
  const scrolling = prompt.includes('[studio-scroll]')
    ? setInterval(() => {
        const output = Array.from(
          { length: 30 },
          (_, index) => `\nStudio fixture scroll line ${lines + index + 1}`,
        ).join('');
        lines += 30;
        chunk(response, output);
        if (lines >= 300) clearInterval(scrolling);
      }, 80)
    : undefined;
  response.once('close', () => {
    clearTimeout(timer);
    clearInterval(scrolling);
    if (receipt.state === 'forwarding') receipt.state = 'unknown';
  });
}
async function submitCore(
  request: IncomingMessage,
  response: ServerResponse,
  context: { keyId: string; rows: Map<string, CoreChatReceipt>; rejected: Set<string> },
) {
  const body = await readAuthTestJson(request);
  const intentId = request.headers['idempotency-key'];
  if (
    request.method !== 'POST' ||
    !body ||
    typeof body.model !== 'string' ||
    !Array.isArray(body.messages) ||
    typeof intentId !== 'string'
  )
    return respondAuthTest(response, null, 400);
  if (context.rows.has(intentId)) return respondAuthTest(response, null, 409);
  const last: unknown = body.messages.at(-1);
  const prompt =
    last && typeof last === 'object' && 'content' in last && typeof last.content === 'string'
      ? last.content
      : '';
  const firstRetry = prompt.includes('[studio-retry]') && !context.rejected.has(prompt);
  if (firstRetry) context.rejected.add(prompt);
  if (firstRetry || prompt.includes('[studio-rejected]'))
    return respondAuthTest(response, null, 422);
  const receipt: CoreChatReceipt = {
    id: randomUUID(),
    keyId: context.keyId,
    model: body.model,
    state: 'forwarding',
    createdAt: new Date().toISOString(),
  };
  context.rows.set(intentId, receipt);
  streamReply(response, receipt, prompt);
}
export async function dispatchCoreChatUpstream(
  request: IncomingMessage,
  response: ServerResponse,
  account: AuthTestAccount,
) {
  const url = new URL(request.url ?? '/', 'https://localhost');
  const match = /^\/core\/internal\/v1\/keys\/(\d+)\/(chat\/completions|requests\/by-intent)$/.exec(
    url.pathname,
  );
  const playground = /^\/core\/v1\/playground\/(chat\/completions|requests\/by-intent)$/.exec(
    url.pathname,
  );
  if (!match && !playground) return false;
  let keyId = 'playground';
  let operation = playground?.[1] ?? '';
  if (match) {
    if (request.headers['x-oneaster-service-token'] !== coreChatTestServiceToken) {
      respondAuthTest(response, null, 403);
      return true;
    }
    [, keyId, operation] = match;
    const key = readConsoleTestKeys(account).find(
      (item) => item.id === keyId && item.enabled && item.status === 'active',
    );
    if (!key) {
      respondAuthTest(response, null, 404);
      return true;
    }
  }
  const rows = accountReceipts(account);
  if (request.method === 'GET' && operation === 'requests/by-intent')
    readReceipt(response, rows.get(url.searchParams.get('intent_id') ?? ''), keyId);
  else {
    let failures = rejected.get(account);
    if (!failures) {
      failures = new Set();
      rejected.set(account, failures);
    }
    await submitCore(request, response, { keyId, rows, rejected: failures });
  }
  return true;
}
