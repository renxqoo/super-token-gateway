import { GatewayError, optionalObject, text } from "@gateway/contracts";
import { readUpstreamRefusal } from "./response.ts";

function hasRefusalText(value: unknown): boolean {
  return readUpstreamRefusal(value).length > 0;
}

function hasResponsesRefusalPart(raw: unknown): boolean {
  const part = optionalObject(raw);
  return part.type === "refusal" && hasRefusalText(part.refusal);
}

function hasResponsesRefusalItem(raw: unknown): boolean {
  const item = optionalObject(raw);
  return (
    item.type === "message" &&
    Array.isArray(item.content) &&
    item.content.some(hasResponsesRefusalPart)
  );
}

function hasResponsesRefusal(
  type: string,
  body: Record<string, unknown>,
  terminal: boolean,
): boolean {
  if (type === "response.refusal.delta") return hasRefusalText(body.delta);
  if (type === "response.refusal.done") return hasRefusalText(body.refusal);
  if (type === "response.content_part.added" || type === "response.content_part.done")
    return hasResponsesRefusalPart(body.part);
  if (type === "response.output_item.added" || type === "response.output_item.done")
    return hasResponsesRefusalItem(body.item);
  const output = terminal ? optionalObject(body.response).output : undefined;
  return Array.isArray(output) && output.some(hasResponsesRefusalItem);
}

export function responsesStreamError(
  type: string,
  body: Record<string, unknown>,
  terminal: boolean,
  rejectRefusal: boolean,
): GatewayError | undefined {
  const { status, error } = optionalObject(body.response);
  if (error || status === "failed" || status === "cancelled")
    return new GatewayError(502, "provider_stream_error", "Provider reported a stream error");
  const expectedStatus = type === "response.completed" ? "completed" : "incomplete";
  if (terminal && status !== undefined && status !== expectedStatus)
    return new GatewayError(502, "invalid_upstream", "Inconsistent Responses terminal status");
  if (rejectRefusal && hasResponsesRefusal(type, body, terminal))
    return new GatewayError(502, "conversion_loss", "Unsupported Responses refusal");
  return undefined;
}

export type ResponsesToolFrame = {
  kind: "start" | "delta" | "snapshot" | "close";
  arguments: string;
  id?: string;
  name?: string;
  incomplete?: true;
};

export function readResponsesToolFrame(
  type: string,
  body: Record<string, unknown>,
): ResponsesToolFrame | undefined {
  if (type === "response.function_call_arguments.delta")
    return { kind: "delta", arguments: text(body.delta) };
  if (type === "response.function_call_arguments.done")
    return { kind: "snapshot", arguments: text(body.arguments) };
  if (type !== "response.output_item.added" && type !== "response.output_item.done") return;
  const item = optionalObject(body.item);
  if (item.type !== "function_call") return;
  return {
    kind: type === "response.output_item.added" ? "start" : "close",
    arguments: text(item.arguments),
    ...(typeof item.call_id === "string" ? { id: item.call_id } : {}),
    ...(typeof item.name === "string" ? { name: item.name } : {}),
    ...(item.status === "incomplete" ? { incomplete: true } : {}),
  };
}

export class ResponsesToolArguments {
  private readonly byIndex = new Map<number, { text: string; started: boolean } | null>();
  private retainedCharacters = 0;

  constructor(private readonly maxCharacters: number) {}

  hasToolWithoutIdentity(): boolean {
    for (const tool of this.byIndex.values()) if (tool?.text && !tool.started) return true;
    return false;
  }

  assertSnapshotIncludes(items: readonly unknown[]): void {
    for (const index of this.byIndex.keys()) {
      if (optionalObject(items[index]).type !== "function_call")
        throw new GatewayError(
          502,
          "conversion_loss",
          "Responses terminal snapshot omitted a streamed tool",
        );
    }
  }

  close(index: number): void {
    const previous = this.byIndex.get(index);
    this.byIndex.set(index, null);
    this.retainedCharacters -= previous?.text.length ?? 0;
  }

  observe(index: number, frame: ResponsesToolFrame, converting: boolean) {
    if (!Number.isSafeInteger(index) || index < 0)
      throw new GatewayError(502, "invalid_upstream", "Invalid Responses tool output index");
    const current = this.byIndex.get(index);
    if (current === null) return { addition: "", full: "", startsTool: false, alreadyClosed: true };
    const previous = current?.text ?? "";
    let addition = frame.arguments;
    if (addition && frame.kind !== "delta") {
      if (!addition.startsWith(previous))
        throw new GatewayError(
          502,
          "conversion_loss",
          "Responses tool arguments changed after streaming",
        );
      addition = addition.slice(previous.length);
    }
    const full = previous + addition;
    const startsTool =
      frame.kind === "start" ||
      (frame.kind === "close" && !current?.started && (full.length > 0 || Boolean(frame.name)));
    if (converting && startsTool && !frame.name)
      throw new GatewayError(502, "conversion_loss", "Responses tool call is missing its name");
    if (frame.kind === "close") {
      this.close(index);
    } else if (addition || frame.kind === "start") {
      this.byIndex.set(index, {
        text: full,
        started: frame.kind === "start" || Boolean(current?.started),
      });
      this.retainedCharacters += addition.length;
    }
    if (this.retainedCharacters + this.byIndex.size * 32 > this.maxCharacters)
      throw new GatewayError(
        502,
        "conversion_limit",
        "Responses tool argument observations exceed limit",
      );
    return { addition, full, startsTool, alreadyClosed: false };
  }
}
