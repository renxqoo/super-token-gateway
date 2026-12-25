import { object, optionalObject, text } from "../values/errors.ts";
import type { Protocol } from "../values/vocabulary.ts";
import { decodeGeminiTools, extractGeminiToolChoice } from "./request-gemini.ts";
import type { NormalRequest } from "./request-policy.ts";
import type { RequestDecodeContext } from "./request-decode-chat.ts";

type ToolDecodeContext = Pick<
  RequestDecodeContext,
  "mode" | "recordDrop" | "unsupported" | "list" | "onlyKeys"
>;

export function decodeRequestTools(
  body: Record<string, unknown>,
  source: Protocol,
  result: NormalRequest,
  ctx: ToolDecodeContext,
): void {
  const { mode, recordDrop, unsupported, list, onlyKeys } = ctx;
  if (body.tools) {
    if (source === "gemini") {
      result.tools.push(...decodeGeminiTools(body.tools, { list, onlyKeys, unsupported }));
    } else {
      for (const value of list(body.tools)) {
        const tool = object(value);
        const fn = source === "chat" ? object(tool.function) : tool;
        if (source === "chat") onlyKeys(tool, ["type", "function"], "tool");
        if (source === "messages" && fn.cache_control !== undefined) {
          if (mode === "compat") recordDrop("tools.cache_control");
          else unsupported("tool.cache_control");
        }
        onlyKeys(
          fn,
          [
            "type",
            "name",
            "description",
            "parameters",
            "input_schema",
            "strict",
            ...(source === "messages" ? ["eager_input_streaming"] : []),
            ...(source === "messages" && mode === "compat" ? ["cache_control"] : []),
          ],
          "tool",
        );
        if ((source === "chat" || source === "responses") && tool.type !== "function")
          unsupported("hosted tools");
        if (source === "messages" && tool.type !== undefined && tool.type !== "custom")
          unsupported("versioned tool");
        const eager = fn.eager_input_streaming;
        if (eager !== undefined && typeof eager !== "boolean")
          unsupported("tool.eager_input_streaming");
        const strict = fn.strict ?? (source === "chat" ? false : undefined);
        if (strict !== undefined && typeof strict !== "boolean") unsupported("tool.strict");
        if (strict === true && source === "messages") unsupported("strict tool validation");
        const schema = fn.parameters ?? fn.input_schema;
        if (
          strict === true &&
          schema !== undefined &&
          schema !== null &&
          (typeof schema !== "object" || Array.isArray(schema))
        )
          unsupported("tool.parameters");
        result.tools.push({
          name: text(fn.name),
          description: text(fn.description),
          schema:
            strict === true && (schema === undefined || schema === null)
              ? { type: "object", properties: {}, required: [], additionalProperties: false }
              : optionalObject(schema),
          ...(typeof strict === "boolean" ? { strict } : {}),
          ...(typeof eager === "boolean" ? { eagerInputStreaming: eager } : {}),
        });
      }
    }
  }

  const choice =
    source === "gemini" ? extractGeminiToolChoice(body, onlyKeys, unsupported) : body.tool_choice;
  if (typeof choice === "string") {
    if (!["auto", "none", "required"].includes(choice)) unsupported("tool_choice");
    result.toolChoice = choice as "auto" | "none" | "required";
  } else if (choice !== undefined && choice !== null) {
    if (typeof choice !== "object" || Array.isArray(choice) || !Object.keys(choice).length)
      unsupported("tool_choice");
    const c = object(choice);
    onlyKeys(
      c,
      [
        "type",
        "mode",
        "name",
        "function",
        "allowedFunctionNames",
        "allowed_function_names",
        "disable_parallel_tool_use",
      ],
      "tool_choice",
    );
    if (c.function) onlyKeys(object(c.function), ["name"], "tool_choice.function");
    if (c.disable_parallel_tool_use !== undefined) {
      if (typeof c.disable_parallel_tool_use !== "boolean")
        unsupported("disable_parallel_tool_use");
      result.parallelToolCalls = !(c.disable_parallel_tool_use as boolean);
    }
    if (c.type !== undefined && c.mode !== undefined) unsupported("tool_choice");
    const hasFn = c.function !== undefined && c.function !== null;
    const name = text(c.name ?? optionalObject(c.function).name);
    if (c.type === "none" || c.mode === "NONE") {
      if (name || hasFn) unsupported("tool_choice");
      result.toolChoice = "none";
    } else if (c.type === "auto" || c.mode === "AUTO") {
      if (name || hasFn) unsupported("tool_choice");
      result.toolChoice = "auto";
    } else if (c.type === "any" || c.mode === "ANY") {
      if (name || hasFn) unsupported("tool_choice");
      result.toolChoice = "required";
    } else if (c.type === "function" || c.type === "tool") {
      if (
        !name ||
        (c.name !== undefined && hasFn) ||
        !result.tools.some((tool) => tool.name === name)
      )
        unsupported("tool_choice");
      result.toolChoice = { name };
    } else {
      unsupported("tool_choice");
    }
    if (
      c.allowedFunctionNames !== undefined &&
      c.allowedFunctionNames !== null &&
      c.allowed_function_names !== undefined &&
      c.allowed_function_names !== null
    ) {
      unsupported("allowedFunctionNames");
    }
    const allowedNames = c.allowedFunctionNames ?? c.allowed_function_names;
    if (source === "gemini" && allowedNames !== undefined && allowedNames !== null) {
      const names = list(allowedNames);
      if (
        c.mode !== "ANY" ||
        !names.length ||
        names.some(
          (entry) => typeof entry !== "string" || !result.tools.some((tool) => tool.name === entry),
        )
      )
        unsupported("allowedFunctionNames");
      result.tools = result.tools.filter((tool) => names.includes(tool.name));
      if (names.length === 1) result.toolChoice = { name: String(names[0]) };
    }
  }
}
