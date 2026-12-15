import type { IncomingMessage } from 'node:http';

export interface StudioTestInput {
  model: string;
  messages: { role: 'system' | 'user' | 'assistant'; content: string }[];
  max_tokens: number;
  stream: boolean;
  temperature?: number;
}

export interface StudioTestIntent {
  id: string;
  token_id: string;
  protocol: 'chat';
  input: StudioTestInput;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function message(value: unknown) {
  return (
    record(value) &&
    ['system', 'user', 'assistant'].includes(String(value.role)) &&
    typeof value.content === 'string' &&
    !value.content.includes('\0') &&
    Object.keys(value).every((key) => ['role', 'content'].includes(key))
  );
}

function temperature(value: unknown) {
  return (
    value === undefined ||
    (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 2)
  );
}

function isInput(value: unknown): value is StudioTestInput {
  return (
    record(value) &&
    typeof value.model === 'string' &&
    value.model.length > 0 &&
    Array.isArray(value.messages) &&
    value.messages.length > 0 &&
    value.messages.length <= 128 &&
    value.messages.every(message) &&
    typeof value.max_tokens === 'number' &&
    Number.isInteger(value.max_tokens) &&
    value.max_tokens >= 1 &&
    value.max_tokens <= 65536 &&
    typeof value.stream === 'boolean' &&
    temperature(value.temperature)
  );
}

function isIntent(value: unknown): value is StudioTestIntent {
  return (
    record(value) &&
    typeof value.id === 'string' &&
    /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(value.id) &&
    typeof value.token_id === 'string' &&
    /^[1-9]\d*$/.test(value.token_id) &&
    value.protocol === 'chat' &&
    isInput(value.input)
  );
}

export async function readStudioTestIntent(
  request: IncomingMessage,
): Promise<StudioTestIntent | null> {
  let text = '';
  request.setEncoding('utf8');
  for await (const chunk of request) {
    if (typeof chunk !== 'string') return null;
    text += chunk;
    if (Buffer.byteLength(text) > 262144) return null;
  }
  try {
    const value: unknown = JSON.parse(text);
    return isIntent(value) ? value : null;
  } catch {
    return null;
  }
}
