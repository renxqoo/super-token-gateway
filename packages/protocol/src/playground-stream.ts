import { optionalObject, text } from "@gateway/contracts";
import type { Operation } from "@gateway/kernel";
import { hasConversationCompletion } from "./finish.ts";
import { SSEParser } from "./sse.ts";

export async function readPlaygroundStream(
  body: ReadableStream<Uint8Array>,
  protocol: Operation,
  onFrame: (body: Record<string, unknown>) => void,
): Promise<void> {
  const parser = new SSEParser();
  const reader = body.getReader();
  let reachedEof = false;
  let complete = false;
  try {
    while (!reachedEof) {
      const { done, value } = await reader.read();
      reachedEof = done;
      const { events, error: framingError } = parser.read(value ?? new Uint8Array(), done);
      for (const event of events) {
        if (!event.data) continue;
        if (event.data === "[DONE]" && protocol === "chat") {
          complete = true;
          continue;
        }
        const body = optionalObject(JSON.parse(event.data));
        const error = body.error ?? optionalObject(body.response).error;
        if (
          error ||
          event.event === "error" ||
          body.type === "error" ||
          body.type === "response.failed"
        )
          throw new Error(text(optionalObject(error).message, text(body.message, "推理流失败")));
        if (protocol === "messages") complete ||= text(body.type, event.event) === "message_stop";
        else if (protocol === "responses")
          complete ||= hasConversationCompletion("responses", { type: event.event, ...body });
        else if (protocol === "gemini") complete ||= hasConversationCompletion("gemini", body);
        onFrame(body);
      }
      if (framingError) throw framingError;
    }
    if (!complete || parser.incomplete) throw new Error("推理流在完成前断开");
  } finally {
    if (!reachedEof) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
