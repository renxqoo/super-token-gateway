import { resolveProviderPlugin } from "@gateway/plugin-engine";
import {
  mergeOverridesForResolved,
  SSEParser,
  StreamTranslator,
  TokenizerOutputCapture,
} from "@gateway/ai";
import conversations from "./conversations.json";

export function captureProviderChat(provider: "deepseek" | "minimax", bytes: Uint8Array) {
  const resolved = resolveProviderPlugin(provider, null, null);
  if (!resolved) throw new Error(`Missing provider for recording: ${provider}`);
  const model = conversations[provider].upstream_request.model;
  const overrides = mergeOverridesForResolved(resolved, model);
  const translator = new StreamTranslator("chat", "chat", resolved.config.usage_dialect, model, {
    reasoningPath: overrides.chatReasoningPath,
    cachePartition: overrides.usage_cache_partition,
  });
  const capture = new TokenizerOutputCapture("chat");
  translator.observedOutput.capture = capture;
  for (const frame of new SSEParser().feed(bytes, true)) translator.consume(frame);
  return { capture, translator };
}
