import {
  hasMessageNamespace,
  type InterfaceMessages,
  type PublishedPageMessages,
} from './message-contract';

function includesCopy<N extends keyof PublishedPageMessages>(
  messages: InterfaceMessages,
  name: N,
): messages is InterfaceMessages & Pick<PublishedPageMessages, N> {
  return hasMessageNamespace(messages, name);
}

export function pageMessages<N extends keyof PublishedPageMessages>(
  messages: InterfaceMessages,
  name: N,
): PublishedPageMessages[N] | null {
  if (!includesCopy(messages, name)) return null;
  const copy: Pick<PublishedPageMessages, N> = messages;
  return copy[name];
}
