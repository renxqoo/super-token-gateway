import type { UIMessage } from 'ai';
import {
  maxText,
  maxChatRequestBytes,
  operations,
  submissionTarget,
  type PlaygroundIdentity,
  type PlaygroundModel,
} from './contract';
import { requestWindow, requestMessages } from './chat-window';
import { nativeRequest } from './native-request';

interface ChatBudgetInput {
  model: PlaygroundModel;
  identity: PlaygroundIdentity;
  messages: UIMessage[];
  settings: Record<string, string | number | undefined>;
  systemPrompt: string;
  signal: AbortSignal;
}

export async function fitChatWindow({
  model,
  messages,
  settings,
  systemPrompt,
  signal,
}: ChatBudgetInput) {
  const context = model.contextWindowTokens;
  if (!context || !Number.isSafeInteger(context) || context < 1)
    throw new Error('budgetUnavailable');
  let window = requestWindow(messages);
  for (;;) {
    await Promise.resolve();
    signal.throwIfAborted();
    const selected = requestMessages(window);
    const input = {
      ...submissionTarget(model, operations.chat),
      settings,
      messages: selected,
      systemPrompt: systemPrompt || undefined,
    };
    const native = nativeRequest(input);
    const bytes = new TextEncoder().encode(
      JSON.stringify({ ...input, nativeBody: native.body }),
    ).length;
    if (
      fitsTransport(bytes, selected, systemPrompt) &&
      estimateInput(selected, systemPrompt) + Number(settings.maxOutputTokens) <= context
    )
      return { messages: window, estimated: true };
    if (window.length <= 1) throw new Error('contextBudget');
    window = window.slice(2);
  }
}

function fitsTransport(
  bytes: number,
  messages: ReturnType<typeof requestMessages>,
  systemPrompt: string,
) {
  return (
    bytes <= maxChatRequestBytes &&
    messages.every((message) => message.content.length <= maxText) &&
    systemPrompt.length <= maxText
  );
}

export function estimateInput(messages: ReturnType<typeof requestMessages>, systemPrompt: string) {
  const encoder = new TextEncoder();
  const system = systemPrompt ? encoder.encode(systemPrompt).length + 32 : 0;
  return (
    64 +
    system +
    messages.reduce((total, message) => total + encoder.encode(message.content).length + 32, 0)
  );
}
