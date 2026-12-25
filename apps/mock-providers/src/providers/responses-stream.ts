import type { DialectBuildInput } from "./dialects.ts";
import { sse } from "./http.ts";

export function buildResponsesStreamEvents(
  input: DialectBuildInput,
  unaryValue: Record<string, unknown>,
): string[] {
  const {
    output,
    repeat,
    tool,
    toolCallId,
    toolFunction,
    toolDeltas,
    truncate,
    extendedThinking,
    thinkingText,
    thinkingSignature,
  } = input;
  const events: string[] = [];
  const inProgress = { ...unaryValue, status: "in_progress", output: [], usage: null };
  events.push(sse({ type: "response.created", response: inProgress }, "response.created"));
  events.push(sse({ type: "response.in_progress", response: inProgress }, "response.in_progress"));

  let outputIndex = 0;
  if (extendedThinking) {
    events.push(
      sse(
        {
          type: "response.output_item.added",
          output_index: outputIndex,
          item: { id: "rs_1", type: "reasoning", status: "in_progress", summary: [] },
        },
        "response.output_item.added",
      ),
    );
    events.push(
      sse(
        {
          type: "response.reasoning_summary_part.added",
          output_index: outputIndex,
          item_id: "rs_1",
          summary_index: 0,
          part: { type: "summary_text", text: "" },
        },
        "response.reasoning_summary_part.added",
      ),
    );
    events.push(
      sse(
        {
          type: "response.reasoning_summary_text.delta",
          output_index: outputIndex,
          item_id: "rs_1",
          summary_index: 0,
          delta: thinkingText,
        },
        "response.reasoning_summary_text.delta",
      ),
    );
    events.push(
      sse(
        {
          type: "response.reasoning_summary_text.done",
          output_index: outputIndex,
          item_id: "rs_1",
          summary_index: 0,
          text: thinkingText,
        },
        "response.reasoning_summary_text.done",
      ),
    );
    events.push(
      sse(
        {
          type: "response.reasoning_summary_part.done",
          output_index: outputIndex,
          item_id: "rs_1",
          summary_index: 0,
          part: { type: "summary_text", text: thinkingText },
        },
        "response.reasoning_summary_part.done",
      ),
    );
    events.push(
      sse(
        {
          type: "response.output_item.done",
          output_index: outputIndex,
          item: {
            id: "rs_1",
            type: "reasoning",
            status: "completed",
            summary: [{ type: "summary_text", text: thinkingText }],
            encrypted_content: thinkingSignature,
          },
        },
        "response.output_item.done",
      ),
    );
    outputIndex += 1;
  }

  if (tool) {
    events.push(
      sse(
        {
          type: "response.output_item.added",
          output_index: outputIndex,
          item: {
            type: "function_call",
            id: "fc_1",
            status: "in_progress",
            call_id: toolCallId,
            name: toolFunction.name,
            arguments: "",
          },
        },
        "response.output_item.added",
      ),
    );
    for (const delta of toolDeltas) {
      events.push(
        sse(
          {
            type: "response.function_call_arguments.delta",
            output_index: outputIndex,
            item_id: "fc_1",
            delta,
          },
          "response.function_call_arguments.delta",
        ),
      );
    }
    if (!truncate) {
      events.push(
        sse(
          {
            type: "response.function_call_arguments.done",
            output_index: outputIndex,
            item_id: "fc_1",
            name: toolFunction.name,
            arguments: toolFunction.arguments,
          },
          "response.function_call_arguments.done",
        ),
      );
      events.push(
        sse(
          {
            type: "response.output_item.done",
            output_index: outputIndex,
            item: {
              type: "function_call",
              id: "fc_1",
              status: "completed",
              call_id: toolCallId,
              name: toolFunction.name,
              arguments: toolFunction.arguments,
            },
          },
          "response.output_item.done",
        ),
      );
      events.push(sse({ type: "response.completed", response: unaryValue }, "response.completed"));
    }
    return events;
  }

  events.push(
    sse(
      {
        type: "response.output_item.added",
        output_index: outputIndex,
        item: {
          type: "message",
          id: "msg_1",
          role: "assistant",
          status: "in_progress",
          content: [],
        },
      },
      "response.output_item.added",
    ),
  );
  events.push(
    sse(
      {
        type: "response.content_part.added",
        output_index: outputIndex,
        item_id: "msg_1",
        content_index: 0,
        part: { type: "output_text", text: "", annotations: [] },
      },
      "response.content_part.added",
    ),
  );
  const pieces = Array.from({ length: repeat }, () => output);
  for (const delta of pieces) {
    events.push(
      sse(
        {
          type: "response.output_text.delta",
          output_index: outputIndex,
          item_id: "msg_1",
          content_index: 0,
          delta,
        },
        "response.output_text.delta",
      ),
    );
  }
  if (!truncate) {
    const fullText = pieces.join("");
    events.push(
      sse(
        {
          type: "response.output_text.done",
          output_index: outputIndex,
          item_id: "msg_1",
          content_index: 0,
          text: fullText,
        },
        "response.output_text.done",
      ),
    );
    events.push(
      sse(
        {
          type: "response.content_part.done",
          output_index: outputIndex,
          item_id: "msg_1",
          content_index: 0,
          part: { type: "output_text", text: fullText, annotations: [] },
        },
        "response.content_part.done",
      ),
    );
    events.push(
      sse(
        {
          type: "response.output_item.done",
          output_index: outputIndex,
          item: {
            type: "message",
            id: "msg_1",
            role: "assistant",
            status: "completed",
            content: [{ type: "output_text", text: fullText, annotations: [] }],
          },
        },
        "response.output_item.done",
      ),
    );
    events.push(sse({ type: "response.completed", response: unaryValue }, "response.completed"));
  }
  return events;
}
