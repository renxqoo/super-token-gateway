import { z } from 'zod';
import { maxText } from './contract';
import { conversationWindow } from './chat-window';
import type { ChatSnapshot } from './chat-history';

const textMessage = z.object({
  id: z.string(),
  role: z.enum(['user', 'assistant']),
  parts: z.array(z.object({ type: z.literal('text'), text: z.string() })),
});
const pending = z.object({
  original: z.object({
    intentId: z.string().uuid(),
    requestId: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,100}$/)
      .optional(),
    model: z.string(),
    path: z.literal('/pg/chat/completions'),
    createdAt: z.number(),
  }),
  userMessageId: z.string(),
  unfinished: z.boolean(),
});
const snapshot = z.object({
  schemaVersion: z.union([z.literal(1), z.literal(2)]),
  revision: z.number().int().nonnegative(),
  conversationId: z.string().uuid(),
  draft: z.string().max(maxText),
  messages: z.array(textMessage).max(42),
  settings: z.object({
    maxOutputTokens: z.string(),
    temperature: z.string(),
    reasoningEffort: z.string(),
    systemPrompt: z.string().max(maxText),
  }),
  pending: pending.optional(),
  requests: z.array(pending).max(21).optional(),
});

export function parseChatSnapshot(value: unknown, model: string): ChatSnapshot | null {
  const parsed = snapshot.safeParse(value);
  if (!parsed.success) return null;
  const { data } = parsed;
  const validPending =
    data.pending?.original.model === model &&
    data.messages.some(
      (message) => message.id === data.pending?.userMessageId && message.role === 'user',
    );
  const retainedPending = validPending ? data.pending : undefined;
  const requests = data.requests?.filter((request) => request.original.model === model);
  const messages = conversationWindow(data.messages, retainedPending, requests);
  return {
    ...data,
    messages,
    requests: requests?.filter(
      (request) =>
        request.original.model === model &&
        messages.some((message) => message.id === request.userMessageId && message.role === 'user'),
    ),
    pending: messages.some((message) => message.id === retainedPending?.userMessageId)
      ? retainedPending
      : undefined,
  };
}
