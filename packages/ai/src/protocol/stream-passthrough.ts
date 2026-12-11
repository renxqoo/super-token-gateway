import { optionalObject } from "../values/errors.ts";
import type { Protocol, Usage, UsageCachePartition } from "../values/vocabulary.ts";
import { applyBodyTransforms, getAtPath } from "../provider/declarative.ts";
import { assertSafeFieldPath } from "../provider/guards.ts";
import type { BodyTransformRule } from "../provider/config.ts";
import { copyExact } from "./json.ts";
import { encodeSSE, type SSEEvent } from "./sse.ts";
import { publicPromptTokens, publicUsage } from "./response.ts";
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
  ["prompt_tokens_details", "audio_tokens", "audio_input_tokens"],
  ["prompt_tokens_details", "image_tokens", "image_input_tokens"],
  ["completion_tokens_details", "reasoning_tokens", "reasoning_tokens"],
  ["completion_tokens_details", "audio_tokens", "audio_output_tokens"],
  ["completion_tokens_details", "image_tokens", "image_output_tokens"],
] as const;

export function createNativeChatUsageTail(
  model: string,
  metersOpenAI: boolean,
  cachePartition?: UsageCachePartition,
) {
  const observedDetails = new Set<(typeof chatUsageDetails)[number][2]>();
  const writes = cachePartition?.writes;
  const configured = writes
    ? ([
        ...writes.total_fields.map((path) => [path, "cache_write_tokens"] as const),
        [writes.ttl_5m_field, "cache_write_5m_tokens"],
        [writes.ttl_1h_field, "cache_write_1h_tokens"],
      ] as const)
    : [];
  const observedWrites = new Map<
    string,
    "cache_write_tokens" | "cache_write_5m_tokens" | "cache_write_1h_tokens"
  >();
  let identity: Record<string, unknown> | undefined;
  let pending: { body: Record<string, unknown>; event: SSEEvent; complete: boolean } | undefined;
  return {
    observe(event: SSEEvent, body: Record<string, unknown>, meteredFinal: boolean): boolean {
      if (!identity && typeof body.id === "string")
        identity = { id: body.id, created: body.created };
      const reported = optionalObject(body.usage);
      if (metersOpenAI) {
        for (const [path, metric] of configured)
          if (path !== undefined && getAtPath(reported, assertSafeFieldPath(path)) !== undefined)
            observedWrites.set(path, metric);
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
      const cacheUpdates: BodyTransformRule[] = [];
      const nativeUsage = observedWrites.size > 0 ? publicUsage(usage, "messages") : {};
      const writeDetails = optionalObject(nativeUsage.cache_creation);
      const cacheValues = {
        cache_write_tokens: nativeUsage.cache_creation_input_tokens,
        cache_write_5m_tokens: writeDetails.ephemeral_5m_input_tokens,
        cache_write_1h_tokens: writeDetails.ephemeral_1h_input_tokens,
      };
      for (const [path, metric] of observedWrites) {
        const parts = assertSafeFieldPath(path);
        const prior = readUsageQuantity(
          optionalObject(getAtPath(reported, parts.slice(0, -1))),
          parts.at(-1)!,
          metric,
        );
        if (prior === usage?.[metric]) continue;
        cacheUpdates.push(
          usage?.[metric] === undefined
            ? { op: "drop", path }
            : { op: "force_set", path, value: cacheValues[metric] },
        );
      }
      const missingDetails = chatUsageDetails.some(
        ([group, key, metric]) =>
          (observedDetails.has(metric) || usage?.[metric] !== undefined) &&
          readUsageQuantity(optionalObject(reported[group]), key, metric) !== usage?.[metric],
      );
      const staleCounts =
        metersOpenAI &&
        pending?.complete &&
        usage?.input_tokens !== undefined &&
        usage.output_tokens !== undefined &&
        (readUsageQuantity(reported, "prompt_tokens", "input_tokens") !==
          publicPromptTokens(usage).toString() ||
          readUsageQuantity(reported, "completion_tokens", "output_tokens") !==
            usage.output_tokens);
      if (
        usage?.output_tokens !== undefined &&
        (pending
          ? !pending.complete || missingDetails || staleCounts || cacheUpdates.length > 0
          : !nativeFinalUsage)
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
            usage: cacheUpdates.length ? applyBodyTransforms(merged, cacheUpdates) : merged,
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
