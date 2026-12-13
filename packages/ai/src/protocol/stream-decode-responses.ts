import { ModelError, providerObject as object, optionalObject } from "../values/errors.ts";
import { isExtendedClientToolCall } from "./responses-tools.ts";
import { ResponsesStreamContent } from "./stream-responses-content.ts";
import {
  readResponsesToolFrame,
  responsesStreamError,
  ResponsesToolArguments,
  type ResponsesToolFrame,
} from "./stream-responses.ts";
import { isResponsesTerminalEvent, responsesIncompleteFinish } from "./finish.ts";
import { observePlaintext } from "./plaintext.ts";
import type { StreamDecoder, StreamDecoderContext } from "./stream-decode.ts";

export function createResponsesStreamDecoder({
  target,
  convert,
  observed,
  converter,
  maxAggregate,
  thinkingDisplay,
}: StreamDecoderContext): StreamDecoder {
  let content: ResponsesStreamContent | undefined;
  let toolArguments: ResponsesToolArguments | undefined;
  let namedCustomTool = false;
  return {
    providerError: (rawType, body) =>
      responsesStreamError(
        rawType,
        body,
        isResponsesTerminalEvent(rawType),
        target !== "responses" && target !== "chat",
      ),
    chatCitations: () => content?.chatCitations(),
    decode(_event, body, rawType, _trackSourceContent, pushDelta) {
      const responsesTerminal = isResponsesTerminalEvent(rawType);
      let hasSourceText = false;
      let hasNamedTool = false;
      let hasClientToolCall =
        rawType === "response.custom_tool_call_input.delta" &&
        (namedCustomTool || (typeof body.item_id === "string" && body.item_id.trim().length > 0)) &&
        typeof body.delta === "string" &&
        body.delta.length > 0;
      let addsThought = false;
      let truncatedTools: number[] | undefined;
      const index = Number(body.output_index ?? 0);
      const lanes = (content ??= new ResponsesStreamContent(
        maxAggregate,
        target,
        observed,
        thinkingDisplay,
      ));
      const observeContent: Parameters<ResponsesStreamContent["consume"]>[3] = (
        delta,
        part,
        kind,
        render = true,
      ) => {
        if (delta.type === "reasoning") addsThought = true;
        else hasSourceText = true;
        observePlaintext(
          observed,
          delta.text,
          kind ?? (delta.type === "refusal" ? "refusal" : "text"),
          delta.index,
          part,
        );
        if (render) pushDelta(delta);
      };
      const observeTool = (
        outputIndex: number,
        frame: ResponsesToolFrame,
        terminalSnapshot = false,
      ) => {
        const argumentsByIndex = (toolArguments ??= new ResponsesToolArguments(maxAggregate));
        const tool = converter?.renderedTool(outputIndex);
        const { addition, full, startsTool, alreadyClosed } = argumentsByIndex.observe(
          outputIndex,
          frame,
          convert,
        );
        if (target === "messages" && frame.kind === "close" && frame.incomplete)
          (truncatedTools ??= []).push(outputIndex);
        if (
          tool &&
          frame.kind === "close" &&
          ((frame.id && frame.id !== tool.id) ||
            (frame.name && frame.name !== tool.name) ||
            (alreadyClosed && frame.arguments !== tool.args) ||
            (terminalSnapshot && !frame.arguments.startsWith(tool.args)))
        )
          throw new ModelError(502, "conversion_loss", "Responses tool changed after streaming");
        hasNamedTool ||= Boolean(frame.name?.trim());
        if (startsTool) observePlaintext(observed, frame.name ?? "", "tool_name", outputIndex);
        observePlaintext(observed, addition, "tool_arguments", outputIndex);
        if (startsTool || (tool && addition)) {
          pushDelta({
            type: "tool",
            index: outputIndex,
            text: tool ? addition : full,
            ...(!tool && frame.id !== undefined ? { id: frame.id } : {}),
            ...(!tool && frame.name !== undefined ? { name: frame.name } : {}),
          });
        }
      };
      const observeItem = (outputIndex: number, item: Record<string, unknown>) => {
        if (item.type === "message") lanes.message(item, outputIndex, observeContent);
        else if (item.type === "reasoning")
          lanes.reasoningSnapshot(outputIndex, item, observeContent);
        else {
          observed.capture?.invalidate();
          if (isExtendedClientToolCall(item)) {
            hasClientToolCall = true;
            namedCustomTool ||= item.type === "custom_tool_call";
          }
          if (convert)
            throw new ModelError(502, "conversion_loss", "Unsupported Responses output item");
        }
      };
      lanes.consume(rawType, body, index, observeContent);
      const toolFrame = readResponsesToolFrame(rawType, body);
      if (toolFrame) observeTool(index, toolFrame);
      else if (
        rawType === "response.output_item.done" &&
        body.item === undefined &&
        converter?.hasTool(index)
      ) {
        toolArguments?.close(index);
      } else if (
        rawType === "response.output_item.added" ||
        (rawType === "response.output_item.done" && body.item !== undefined)
      ) {
        observeItem(index, object(body.item));
      }
      if (responsesTerminal) {
        const { output: items } = optionalObject(body.response);
        if (items !== undefined && !Array.isArray(items))
          throw new ModelError(502, "invalid_upstream", "Invalid Responses output array");
        if (items) {
          lanes.assertSnapshotIncludes(items);
          toolArguments?.assertSnapshotIncludes(items);
        }
        items?.forEach((raw, outputIndex) => {
          const item = object(raw);
          const frame = readResponsesToolFrame("response.output_item.done", { item });
          if (!frame) observeItem(outputIndex, item);
          else {
            if (!frame.name || typeof item.arguments !== "string")
              throw new ModelError(502, "invalid_upstream", "Invalid Responses function call");
            observeTool(outputIndex, frame, true);
          }
        });
      }
      if (responsesTerminal && convert && toolArguments?.hasToolWithoutIdentity())
        throw new ModelError(
          502,
          "conversion_loss",
          "Responses tool arguments are missing their tool call",
        );
      return {
        terminal: responsesTerminal,
        ...(hasClientToolCall && { nonTextOutput: { other: true as const } }),
        hasSourceText,
        hasNamedTool,
        addsThought,
        finish:
          rawType === "response.incomplete" ? responsesIncompleteFinish(body, convert) : undefined,
        ...(truncatedTools ? { truncatedTools } : {}),
        ...(rawType === "response.output_item.done"
          ? {
              closedBlock: {
                index: Number(body.index ?? body.output_index ?? 0),
                untracked: optionalObject(body.item).status === undefined,
              },
            }
          : {}),
      };
    },
  };
}
