import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AuthTestAccount } from '../auth-e2e/auth-test-types';
import { readAuthTestJson } from '../auth-e2e/read-auth-test-json';
import { startGatewayRequest, saveGatewayResponse } from './gateway-request-recovery';
import { respondGatewayTest } from '../auth-e2e/respond-auth-test';

export async function dispatchGatewayChat(
  request: IncomingMessage,
  response: ServerResponse,
  account: AuthTestAccount,
) {
  const url = new URL(request.url ?? '/', 'https://localhost');
  if (url.pathname !== '/pg/chat/completions') return false;
  const body = await readAuthTestJson(request);
  if (
    request.method !== 'POST' ||
    !body ||
    typeof body.model !== 'string' ||
    !Array.isArray(body.messages)
  ) {
    respondGatewayTest(response, null, 400);
    return true;
  }
  const message: unknown = body.messages.at(-1);
  const prompt =
    typeof message === 'object' &&
    message !== null &&
    'content' in message &&
    typeof message.content === 'string'
      ? message.content
      : '';
  if (rejectPrompt(account, prompt)) {
    respondGatewayTest(response, null, 422);
    return true;
  }
  const record = startGatewayRequest(request, response, { owner: account.id, path: url.pathname });
  if (rejectChatPrompt(response, prompt, record)) return true;
  if (prompt.includes('[studio-long-reply]')) {
    const frame = `data: ${JSON.stringify({
      id: 'chatcmpl-test',
      choices: [{ index: 0, delta: { content: ' x'.repeat(20) }, finish_reason: null }],
      provider_metadata: { request_context: 'm'.repeat(512) },
    })}\n\n`;
    response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
    response.end(
      `${frame.repeat(6500)}${chatChunk('\n\n## Full reply received', 'stop')}data: [DONE]\n\n`,
    );
    record.status = 'interrupted';
    return true;
  }
  streamChat(response, prompt, (savedBody, complete) =>
    saveGatewayResponse(record, { type: 'text/event-stream', body: savedBody, complete }),
  );
  return true;
}

function streamChat(
  response: ServerResponse,
  prompt: string,
  save: (body: string, complete: boolean) => void,
) {
  let body = '';
  let complete = false;
  response.once('close', () => save(body, complete));
  response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
  function write(events: string) {
    body += events;
    response.write(events);
  }
  if (prompt.includes('[studio-empty]')) {
    write(chatChunk('', 'stop'));
    complete = true;
    write('data: [DONE]\n\n');
    response.end();
    return;
  }
  write(chatChunk('你好，'));
  const timer = setTimeout(() => {
    if (prompt.includes('[studio-core-error]')) {
      write('data: {"error":{"message":"PRIVATE_CORE_STREAM_DETAILS"}}\n\ndata: [DONE]\n\n');
      response.end();
      return;
    }
    if (prompt.includes('[studio-unknown]')) {
      response.end();
      return;
    }
    let finish = prompt.includes('[studio-length]') ? 'length' : 'stop';
    if (prompt.includes('[studio-other]')) finish = 'other';
    write(chatChunk(`这是流式回复：${prompt}`, finish));
    write(
      `data: ${JSON.stringify({ id: 'chatcmpl-test', choices: [], usage: { prompt_tokens: 12, completion_tokens: 34, total_tokens: 46 } })}\n\n`,
    );
    complete = true;
    write('data: [DONE]\n\n');
    response.end();
  }, chatReplyDelay(prompt));
  const scrolling = scrollChat(response, prompt);
  response.once('close', () => {
    clearTimeout(timer);
    if (scrolling) clearInterval(scrolling);
  });
}

function chatReplyDelay(prompt: string) {
  if (prompt.includes('[studio-hold]')) return 60000;
  return prompt.includes('[studio-delayed-reply]') ? 5000 : 1200;
}

function chatChunk(content: string, finish: string | null = null) {
  return `data: ${JSON.stringify({ id: 'chatcmpl-test', choices: [{ index: 0, delta: { content }, finish_reason: finish }] })}\n\n`;
}

const rejected = new WeakMap<AuthTestAccount, Set<string>>();
function rejectPrompt(account: AuthTestAccount, prompt: string) {
  if (prompt.includes('[studio-rejected]')) return true;
  if (!prompt.includes('[studio-retry]')) return false;
  let prompts = rejected.get(account);
  if (!prompts) {
    prompts = new Set();
    rejected.set(account, prompts);
  }
  if (prompts.has(prompt)) return false;
  prompts.add(prompt);
  return true;
}
function scrollChat(
  response: ServerResponse,
  prompt: string,
): ReturnType<typeof setInterval> | null {
  if (!prompt.includes('[studio-scroll]')) return null;
  let lines = 0;
  const timer = setInterval(() => {
    const content = Array.from(
      { length: 30 },
      (_, index) => `\nStudio fixture scroll line ${lines + index + 1}`,
    ).join('');
    lines += 30;
    response.write(
      `data: ${JSON.stringify({ id: 'chatcmpl-test', choices: [{ index: 0, delta: { content }, finish_reason: null }] })}\n\n`,
    );
    if (lines >= 300) clearInterval(timer);
  }, 80);
  return timer;
}

function rejectChatPrompt(
  response: ServerResponse,
  prompt: string,
  record: ReturnType<typeof startGatewayRequest>,
) {
  let error: { type: string; code: string };
  let status: number;
  if (prompt.includes('[playground-supplier-quota]')) {
    error = { type: 'upstream_error', code: 'insufficient_quota' };
    status = 402;
  } else if (prompt.includes('[playground-wallet-quota]')) {
    error = { type: 'new_api_error', code: 'insufficient_user_quota' };
    status = 403;
  } else if (prompt.includes('[playground-key-quota]')) {
    error = { type: 'new_api_error', code: 'pre_consume_token_quota_failed' };
    status = 403;
  } else if (prompt.includes('[studio-core-rate-limit]')) {
    error = { type: 'new_api_error', code: '' };
    status = 429;
  } else return false;
  const body = JSON.stringify({ error: { ...error, message: 'PRIVATE_SUPPLIER_DETAILS' } });
  record.status = 'failed';
  record.result_available = true;
  record.response = { status, body, content_type: 'application/json', complete: true };
  response.writeHead(status, { 'Content-Type': 'application/json' }).end(body);
  return true;
}
