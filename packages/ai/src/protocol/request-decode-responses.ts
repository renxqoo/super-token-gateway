import { object, optionalObject, text } from "../values/errors.ts";
import { messageEnvelopeFields, type NormalRequest } from "./request-policy.ts";
import { jsonArguments, type RequestDecodeContext } from "./request-decode-chat.ts";

export function decodeResponsesReasoning(
  body: Record<string, unknown>,
  result: NormalRequest,
  ctx: Pick<RequestDecodeContext, "mode" | "recordDrop" | "unsupported" | "onlyKeys">,
): void {
  const { mode, recordDrop, unsupported, onlyKeys } = ctx;
  if (body.reasoning === undefined || body.reasoning === null) return;
  if (typeof body.reasoning !== "object" || Array.isArray(body.reasoning)) {
    unsupported("reasoning");
  }
  const reasoning = body.reasoning as Record<string, unknown>;
  if (reasoning.summary !== undefined && reasoning.summary !== null) {
    if (mode === "compat") {
      if (typeof reasoning.summary !== "string") unsupported("reasoning.summary");
      recordDrop("reasoning.summary");
    } else {
      unsupported("reasoning.summary");
    }
  }
  if (reasoning.generate_summary !== undefined && reasoning.generate_summary !== null) {
    if (mode === "compat") {
      if (typeof reasoning.generate_summary !== "string") unsupported("reasoning.generate_summary");
      recordDrop("reasoning.generate_summary");
    } else {
      unsupported("reasoning.generate_summary");
    }
  }
  onlyKeys(
    reasoning,
    ["effort", "summary", ...(mode === "compat" ? ["generate_summary"] : [])],
    "reasoning",
  );
  if (reasoning.effort !== undefined && reasoning.effort !== null) {
    if (typeof reasoning.effort !== "string" || reasoning.effort.trim().length === 0) {
      unsupported("reasoning.effort");
    }
    result.reasoningEffort = reasoning.effort as string;
    result.reasoningEffortField = "reasoning_effort";
  }
}

export function decodeResponsesInput(
  body: Record<string, unknown>,
  ctx: RequestDecodeContext,
): void {
  const {
    unsupported,
    list,
    onlyKeys,
    onlyMessageKeys,
    openaiMessageParts,
    toolResultContent,
    add,
  } = ctx;
  if (body.instructions) add("system", [{ type: "text", text: text(body.instructions) }]);
  if (typeof body.input === "string") {
    add("user", [{ type: "text", text: body.input }]);
    return;
  }
  for (const raw of list(body.input)) {
    const item = object(raw);
    const messageFields = messageEnvelopeFields("responses", item);
    const validateItem = messageFields ? onlyMessageKeys : onlyKeys;
    validateItem(
      item,
      item.type === "function_call"
        ? ["type", "id", "call_id", "name", "arguments", "status"]
        : item.type === "function_call_output"
          ? ["type", "id", "call_id", "output", "status"]
          : item.type === "reasoning"
            ? ["type", "id", "summary", "content", "status", "encrypted_content"]
            : (messageFields ?? ["type", "id", "role", "content", "status"]),
      "input",
    );
    if (item.type === "function_call") {
      add(
        "assistant",
        [
          {
            type: "call",
            id: text(item.call_id),
            name: text(item.name),
            arguments: jsonArguments(item.arguments),
          },
        ],
        "assistant",
      );
    } else if (item.type === "function_call_output") {
      const id = text(item.call_id);
      if (!id.trim()) unsupported("tool result without call ID");
      if (item.output === undefined) unsupported("function_call_output.output");
      const content = toolResultContent(item.output);
      add(
        "user",
        [
          {
            type: "result",
            id,
            name: "",
            ...content,
          },
        ],
        "tool_results",
      );
    } else if (item.type === "reasoning") {
      if (item.encrypted_content !== undefined && item.encrypted_content !== null)
        unsupported("input.encrypted_content");
      const texts: string[] = [];
      for (const segments of [item.summary, item.content]) {
        if (!Array.isArray(segments)) continue;
        for (const entry of segments) {
          const segment = optionalObject(entry);
          if (typeof segment.text === "string" && segment.text.length > 0) texts.push(segment.text);
        }
        if (texts.length > 0) break;
      }
      if (texts.length > 0) {
        add("assistant", [{ type: "reasoning", text: texts.join("") }], "assistant");
      }
    } else if (!item.type || item.type === "message") {
      const phase = item.phase;
      if (
        phase !== undefined &&
        phase !== null &&
        phase !== "commentary" &&
        phase !== "final_answer"
      )
        unsupported("input.phase");
      add(
        item.role,
        openaiMessageParts(item.content, item.role),
        item.role === "assistant" ? "assistant" : undefined,
      );
    } else {
      unsupported(`input type ${text(item.type)}`);
    }
  }
}
