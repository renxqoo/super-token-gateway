import type { UIMessage } from 'ai';
import { expect, test } from 'vitest';
import { conversationWindow, requestWindow, requestMessages } from '../chat-window';

function turn(index: number): UIMessage[] {
  return [
    { id: `u${index}`, role: 'user', parts: [{ type: 'text', text: `Question ${index}` }] },
    { id: `a${index}`, role: 'assistant', parts: [{ type: 'text', text: `Answer ${index}` }] },
  ];
}

test('the 21st turn removes the oldest complete turn and keeps the current prompt intact', () => {
  const messages = Array.from({ length: 20 }, (_, index) => turn(index + 1)).flat();
  messages.push({ id: 'current', role: 'user', parts: [{ type: 'text', text: 'Current prompt' }] });
  const window = requestWindow(messages);
  expect(window).toHaveLength(39);
  expect(window[0].id).toBe('u2');
  expect(window.at(-1)?.id).toBe('current');
  expect(requestMessages(window)).toHaveLength(39);
});

test('saved orphan answers cannot become fabricated context for a new question', () => {
  const messages: UIMessage[] = [
    { id: 'orphan', role: 'assistant', parts: [{ type: 'text', text: 'Recovered answer' }] },
    ...turn(1),
  ];
  expect(requestMessages(messages)).toEqual([
    { role: 'user', content: 'Question 1' },
    { role: 'assistant', content: 'Answer 1' },
  ]);
});

test('a new pending turn preserves 20 complete saved turns until the reply finishes', () => {
  const messages = Array.from({ length: 20 }, (_, index) => turn(index + 1)).flat();
  messages.push({
    id: 'pending',
    role: 'user',
    parts: [{ type: 'text', text: 'Pending question' }],
  });
  expect(conversationWindow(messages)).toHaveLength(41);
  messages.push({
    id: 'partial',
    role: 'assistant',
    parts: [{ type: 'text', text: 'Partial answer' }],
  });
  expect(conversationWindow(messages, { unfinished: true })).toHaveLength(42);
  const complete = conversationWindow(messages, { unfinished: false });
  expect(complete).toHaveLength(40);
  expect(complete[0].id).toBe('u2');
});
