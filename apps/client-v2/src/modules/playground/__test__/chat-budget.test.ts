import type { UIMessage } from 'ai';
import { expect, test, vi } from 'vitest';
import { fitChatWindow } from '../chat-budget';

const model = {
  id: 'published/chat',
  name: 'Published chat',
  slug: 'published-chat',
  locale: 'en',
  contextWindowTokens: 300,
};
const identity = { id: '42', issuer: 'https://core.example' };
function user(id: string, text: string): UIMessage {
  return { id, role: 'user', parts: [{ type: 'text', text }] };
}
function options(messages: UIMessage[], systemPrompt = 'Keep this system instruction') {
  return {
    model,
    identity,
    messages,
    systemPrompt,
    settings: { maxOutputTokens: 100 },
    signal: new AbortController().signal,
  };
}

test('the conservative local estimate reserves output and removes only the oldest complete turn', async () => {
  const messages: UIMessage[] = [
    user('old', 'Old question'),
    { id: 'reply', role: 'assistant', parts: [{ type: 'text', text: 'Old answer' }] },
    user('current', 'Current question'),
  ];
  const result = await fitChatWindow(options(messages));
  expect(result.messages.map((message) => message.id)).toEqual(['current']);
  expect(result.messages[0].parts).toEqual([{ type: 'text', text: 'Current question' }]);
});

test('an oversized system and current question fail without truncation or an inference request', async () => {
  const fetcher = vi.spyOn(globalThis, 'fetch');
  await expect(
    fitChatWindow(
      options([user('current', 'Whole current question')], 'Keep system text. '.repeat(30)),
    ),
  ).rejects.toThrow('contextBudget');
  expect(fetcher).not.toHaveBeenCalled();
  fetcher.mockRestore();
});

test.each([null, -1, 0])(
  'unknown or invalid published context %s never guesses model capacity',
  async (contextWindowTokens) => {
    await expect(
      fitChatWindow({
        ...options([user('current', 'Question')]),
        model: { ...model, contextWindowTokens },
      }),
    ).rejects.toThrow('budgetUnavailable');
  },
);

test('cancellation invalidates a prepared local context window before generation', async () => {
  const controller = new AbortController();
  const pending = fitChatWindow({
    ...options([user('current', 'Question')]),
    signal: controller.signal,
  });
  controller.abort();
  await expect(pending).rejects.toThrow();
});

test('the output reservation includes the conservative message and protocol allowance at the boundary', async () => {
  const input = {
    ...options([user('current', 'Hi')], ''),
    model: { ...model, contextWindowTokens: 198 },
  };
  expect((await fitChatWindow(input)).messages[0].id).toBe('current');
  await expect(
    fitChatWindow({ ...input, model: { ...model, contextWindowTokens: 197 } }),
  ).rejects.toThrow('contextBudget');
});
