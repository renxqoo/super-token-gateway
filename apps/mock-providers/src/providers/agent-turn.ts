import { obj } from "./http.ts";

export const weatherCall = {
  id: "call_1",
  name: "weather",
  city: "北京",
} as const;

function list(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map(obj) : [];
}

function structured(value: unknown): Record<string, unknown> {
  if (typeof value !== "string") return obj(value);
  try {
    return obj(JSON.parse(value));
  } catch {
    return {};
  }
}

export function weatherTurn(
  dialect: string,
  payload: Record<string, unknown>,
  expectedCallId: string,
): "call" | "complete" | "tool_error" | "invalid" {
  const tools = list(payload.tools);
  let declared: boolean;
  let callId: unknown;
  let callName: unknown;
  let args: unknown;
  let resultId: unknown;
  let resultName: unknown;
  let result: unknown;
  if (dialect === "gemini") {
    declared = tools
      .flatMap((tool) => list(tool.functionDeclarations ?? tool.function_declarations))
      .some((tool) => tool.name === weatherCall.name);
    const turns = list(payload.contents);
    const call = obj(list(turns.at(-2)?.parts)[0]?.functionCall);
    const response = obj(list(turns.at(-1)?.parts)[0]?.functionResponse);
    ({ id: callId, name: callName, args } = call);
    ({ id: resultId, name: resultName } = response);
    result = obj(response.response).result ?? response.response;
    if (result !== undefined && resultName !== weatherCall.name) return "invalid";
  } else if (dialect === "responses") {
    declared = tools.some((tool) => tool.type === "function" && tool.name === weatherCall.name);
    const turns = list(payload.input);
    const call = turns.at(-2);
    const response = turns.at(-1);
    if (call?.type === "function_call") {
      ({ call_id: callId, name: callName, arguments: args } = call);
    }
    if (response?.type === "function_call_output") {
      ({ call_id: resultId, output: result } = response);
    }
  } else {
    const turns = list(payload.messages);
    const previous = turns.at(-2);
    const last = turns.at(-1);
    if (dialect === "anthropic") {
      declared = tools.some((tool) => tool.name === weatherCall.name);
      const call = list(previous?.content).find((part) => part.type === "tool_use");
      const response = list(last?.content).find((part) => part.type === "tool_result");
      if (previous?.role === "assistant" && call) {
        ({ id: callId, name: callName, input: args } = call);
      }
      if (last?.role === "user" && response) {
        ({ tool_use_id: resultId, content: result } = response);
      }
    } else {
      declared = tools.some((tool) => obj(tool.function).name === weatherCall.name);
      const call = list(previous?.tool_calls)[0];
      if (previous?.role === "assistant" && call) {
        callId = call.id;
        ({ name: callName, arguments: args } = obj(call.function));
      }
      if (last?.role === "tool") {
        ({ tool_call_id: resultId, content: result } = last);
      }
    }
  }

  if (!declared) return "invalid";
  if (result === undefined && resultId === undefined) return "call";
  if (
    callId !== expectedCallId ||
    resultId !== callId ||
    callName !== weatherCall.name ||
    structured(args).city !== weatherCall.city
  )
    return "invalid";
  const value = structured(result);
  if (value.city !== weatherCall.city) return "invalid";
  if (value.temperature_c === 17) return "complete";
  return value.error === "weather_unavailable" ? "tool_error" : "invalid";
}
