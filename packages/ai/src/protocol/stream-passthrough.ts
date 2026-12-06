import { optionalObject } from "../values/errors.ts";
import type { Protocol, Usage } from "../values/vocabulary.ts";
import { copyExact } from "./json.ts";
import { encodeSSE, type SSEEvent } from "./sse.ts";
import { publicUsage } from "./response.ts";
import { readUsageQuantity } from "./usage.ts";

const passthroughEncoder = new TextEncoder();

export function encodeSameProtocolEvent(
  source: Protocol,
  model: string,
  includeChatUsage: boolean,
  event: SSEEvent,
  body: Record<string, unknown>,
): Uint8Array | undefined {
  let modified = false;
  if (source === "chat" && !includeChatUsage && Object.hasOwn(body, "usage")) {
    if (
      Array.isArray(body.choices) &&
      body.choices.length === 0 &&
      body.usage !== null &&
      body.usage !== undefined
    ) {
      return undefined;
    }
    delete body.usage;
    modified = true;
  }
  if (typeof body.model === "string" && body.model !== model) {
    body.model = model;
    modified = true;
  }
  const nested = optionalObject(body.message);
  if (typeof nested.model === "string" && nested.model !== model) {
    body.message = copyExact(nested, { ...nested, model });
    modified = true;
  }
  if (body.response && typeof optionalObject(body.response).model === "string") {
    const respObj = body.response as Record<string, unknown>;
    if (respObj.model !== model) {
      body.response = copyExact(respObj, { ...respObj, model });
      modified = true;
    }
  }
  return !modified &&
    event.event === "message" &&
    event.wire.startsWith("data: ") &&
    event.wire.indexOf("\n") === event.wire.length - 2
    ? (event.wireBytes ?? passthroughEncoder.encode(event.wire))
    : encodeSSE(body, event.event === "message" ? undefined : event.event);
}

const chatUsageDetails = [
  ["prompt_tokens_details", "cached_tokens", "cached_input_tokens"],
  ["completion_tokens_details", "reasoning_tokens", "reasoning_tokens"],
] as const;

export function createNativeChatUsageTail(model: string, metersOpenAI: boolean) {
  const observedDetails = new Set<(typeof chatUsageDetails)[number][2]>();
  let identity: Record<string, unknown> | undefined;
  let pending: { body: Record<string, unknown>; event: SSEEvent; complete: boolean } | undefined;
  return {
    observe(event: SSEEvent, body: Record<string, unknown>, meteredFinal: boolean): boolean {
      if (!identity && typeof body.id === "string")
        identity = { id: body.id, created: body.created };
      const reported = optionalObject(body.usage);
      if (metersOpenAI) {
        for (const [group, key, metric] of chatUsageDetails) {
          const quantity = optionalObject(reported[group])[key];
          if (quantity !== undefined && quantity !== null) observedDetails.add(metric);
        }
      }
      if (!Array.isArray(body.choices) || body.choices.length !== 0 || !body.usage) return false;
      const complete =
        meteredFinal &&
        reported.prompt_tokens !== undefined &&
        reported.prompt_tokens !== null &&
        reported.completion_tokens !== undefined &&
        reported.completion_tokens !== null;
      if (complete || !pending?.complete) pending = { body, event, complete };
      return true;
    },
    complete(usage: Usage | undefined, nativeFinalUsage: boolean): Uint8Array[] {
      let usageFrame: Uint8Array | undefined;
      const reported = optionalObject(pending?.body.usage);
      const missingDetails = chatUsageDetails.some(
        ([group, key, metric]) =>
          observedDetails.has(metric) &&
          readUsageQuantity(optionalObject(reported[group]), key, metric) !== usage?.[metric],
      );
      const staleCounts =
        metersOpenAI &&
        pending?.complete &&
        usage?.input_tokens !== undefined &&
        usage.output_tokens !== undefined &&
        (readUsageQuantity(reported, "prompt_tokens", "input_tokens") !==
          (BigInt(usage.input_tokens) + BigInt(usage.cached_input_tokens ?? "0")).toString() ||
          readUsageQuantity(reported, "completion_tokens", "output_tokens") !==
            usage.output_tokens);
      if (
        usage?.output_tokens !== undefined &&
        (pending ? !pending.complete || missingDetails || staleCounts : !nativeFinalUsage)
      ) {
        const base = pending?.body ?? identity ?? {};
        const metered = publicUsage(usage, "chat");
        const merged = copyExact(reported, { ...reported, ...metered });
        for (const key of ["prompt_tokens_details", "completion_tokens_details"]) {
          const original = optionalObject(reported[key]);
          merged[key] = copyExact(original, { ...original, ...optionalObject(metered[key]) });
        }
        usageFrame = encodeSSE(
          copyExact(base, {
            ...base,
            model,
            object: "chat.completion.chunk",
            choices: [],
            usage: merged,
          }),
        );
      } else if (pending) {
        usageFrame = encodeSameProtocolEvent("chat", model, true, pending.event, pending.body);
      }
      const done = encodeSSE("[DONE]");
      return usageFrame ? [usageFrame, done] : [done];
    },
  };
}
