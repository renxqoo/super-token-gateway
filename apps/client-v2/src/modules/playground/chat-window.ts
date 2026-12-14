import type { UIMessage } from 'ai';

export function hasCompleteReply(
  { capture, recoveryStatus }: { capture: string | null; recoveryStatus: string | null },
  finishReason: string | undefined,
  message: UIMessage | undefined,
) {
  if (!finishReason || finishReason === 'error' || !message || !messageText(message).trim())
    return false;
  if (recoveryStatus !== null) return recoveryStatus === 'completed' && capture === 'true';
  return (
    (capture === null || capture === 'true') &&
    ['stop', 'length', 'tool-calls', 'content-filter'].includes(finishReason)
  );
}

export function messageText(message: UIMessage) {
  return message.parts.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('');
}

interface TurnState {
  userMessageId?: string;
  unfinished: boolean;
}

export function conversationWindow(
  messages: UIMessage[],
  pending?: TurnState,
  requests: TurnState[] = [],
) {
  const first = messages.findIndex((message) => message.role === 'user');
  if (first < 0) return messages.slice(-1);
  const turns: UIMessage[][] = [];
  for (const message of messages.slice(first)) {
    if (message.role === 'user') turns.push([message]);
    else if (message.role === 'assistant' && turns.at(-1)?.length === 1)
      turns.at(-1)?.push(message);
  }
  const states = new Map(requests.map((request) => [request.userMessageId, request.unfinished]));
  if (pending) states.set(pending.userMessageId ?? turns.at(-1)?.[0].id, pending.unfinished);
  const complete = (turn: UIMessage[]) => turn.length === 2 && states.get(turn[0].id) !== true;
  const completed = turns.filter(complete).slice(-20);
  const current = turns.at(-1);
  return [...completed, ...(current && !complete(current) ? [current] : [])].flat();
}

export function completedHistory(messages: UIMessage[], requests: TurnState[] = []) {
  const window = conversationWindow(messages, undefined, requests);
  const last = window.findLastIndex((message) => message.role === 'user');
  if (last < 0) return [];
  return window.at(-1)?.role === 'assistant' &&
    !requests.find((request) => request.userMessageId === window[last].id)?.unfinished
    ? window
    : window.slice(0, last);
}

export function requestMessages(messages: UIMessage[]) {
  const first = messages.findIndex((message) => message.role === 'user');
  return messages
    .slice(first < 0 ? messages.length : first)
    .flatMap((message) =>
      message.role === 'user' || message.role === 'assistant'
        ? [{ role: message.role, content: messageText(message) }]
        : [],
    );
}

export function editBranch(messages: UIMessage[], id: string) {
  const index = messages.findIndex((message) => message.id === id && message.role === 'user');
  return index < 0
    ? null
    : { messages: messages.slice(0, index), draft: messageText(messages[index]) };
}

export function requestWindow(messages: UIMessage[], requests: TurnState[] = []) {
  const window = conversationWindow(messages, undefined, requests);
  const first = window.findIndex((message) => message.role === 'user');
  return window.slice(Math.max(first, window.length > 40 ? 2 : 0));
}
