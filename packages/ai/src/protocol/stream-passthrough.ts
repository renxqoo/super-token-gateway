import { isPlainObject, optionalObject } from "../values/errors.ts";
import type { Protocol, Usage, UsageCachePartition } from "../values/vocabulary.ts";
import { deleteAtPath, getAtPath, setAtPath } from "../provider/declarative.ts";
import { assertSafeFieldPath } from "../provider/guards.ts";
import { copyExact } from "./json.ts";
import { encodeSSE, type SSEEvent } from "./sse.ts";
import { publicPromptTokens, publicUsage } from "./response.ts";
import {
  openAIIncludedCacheWritePaths,
  openAILongCacheWritePaths,
  openAIUsageInputDetails,
  readUsageQuantity,
} from "./usage.ts";
import { hasIncludedPromptWrites } from "./usage-input.ts";

const passthroughEncoder = new TextEncoder();

function restoreOpenAICacheDetail(
  source: "chat" | "responses",
  body: Record<string, unknown>,
  usage: Usage,
): boolean {
  const payload = source === "responses" ? optionalObject(body.response) : body;
  if (!isPlainObject(payload.usage)) return false;
  const key = openAIUsageInputDetails[source];
  const detail = optionalObject(payload.usage[key]);
  const writes = readUsageQuantity(detail, "cache_write_tokens", "cache_write_tokens");
  const cached = readUsageQuantity(detail, "cached_tokens", "cached_input_tokens");
  const long = readUsageQuantity(
    optionalObject(detail.cache_write_tokens_details),
    "ttl_12h_tokens",
    "cache_write_12h_tokens",
  );
  if (
    writes === usage.cache_write_tokens &&
    cached === usage.cached_input_tokens &&
    long === usage.cache_write_12h_tokens
  )
    return false;
  const metered = optionalObject(publicUsage(usage, source)[key]);
  payload.usage = copyExact(payload.usage, {
    ...payload.usage,
    [key]: copyExact(detail, {
      ...detail,
      ...(usage.cached_input_tokens === undefined ? {} : { cached_tokens: metered.cached_tokens }),
      cache_write_tokens: metered.cache_write_tokens,
      ...(long === usage.cache_write_12h_tokens
        ? {}
        : { cache_write_tokens_details: metered.cache_write_tokens_details }),
    }),
  });
  return true;
}

function isCanonicalPassthroughWire(event: SSEEvent): boolean {
  const wire = event.wire;
  const len = wire.length;
  if (event.event === "message") {
    return (
      len >= 8 &&
      wire.startsWith("data: ") &&
      wire.charCodeAt(len - 1) === 10 &&
      wire.indexOf("\n") === len - 2
    );
  }
  const name = event.event;
  if (!name) return false;
  const nameLen = name.length;
  const dataStart = 7 + nameLen + 7;
  return (
    len >= dataStart + 2 &&
    wire.startsWith("event: ") &&
    wire.startsWith(name, 7) &&
    wire.startsWith("\ndata: ", 7 + nameLen) &&
    wire.charCodeAt(len - 1) === 10 &&
    wire.indexOf("\n", dataStart) === len - 2
  );
}

export type SameProtocolEventOptions = {
  chatCreated?: number | undefined;
  assignSequenceNumber?: ((current: unknown) => number | undefined) | undefined;
};

export function encodeSameProtocolEvent(
  source: Protocol,
  model: string,
  includeChatUsage: boolean,
  event: SSEEvent,
  body: Record<string, unknown>,
  meteredUsage?: Usage,
  options?: SameProtocolEventOptions,
): Uint8Array | undefined {
  let modified = false;
  if (source === "chat") {
    if (!includeChatUsage && Object.hasOwn(body, "usage")) {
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
    if (typeof body.object !== "string" || body.object.length === 0) {
      body.object = "chat.completion.chunk";
      modified = true;
    }
    if (typeof body.created !== "number" || !Number.isFinite(body.created)) {
      body.created = options?.chatCreated ?? Math.floor(Date.now() / 1000);
      modified = true;
    }
  }
  if (source === "responses" && options?.assignSequenceNumber) {
    const assigned = options.assignSequenceNumber(body.sequence_number);
    if (assigned !== undefined) {
      body.sequence_number = assigned;
      modified = true;
    }
  }
  if (source === "gemini" && Array.isArray(body.candidates)) {
    let candidatesChanged = false;
    const normalizedCandidates = body.candidates.map((cand) => {
      if (isPlainObject(cand) && !isPlainObject(cand.content)) {
        candidatesChanged = true;
        return copyExact(cand, { ...cand, content: { role: "model", parts: [] } });
      }
      return cand;
    });
    if (candidatesChanged) {
      body.candidates = normalizedCandidates;
      modified = true;
    }
  }
  if (
    meteredUsage &&
    hasIncludedPromptWrites(meteredUsage) &&
    (source === "chat" || source === "responses")
  )
    modified = restoreOpenAICacheDetail(source, body, meteredUsage) || modified;
  if (typeof body.model === "string" && body.model !== model) {
    body.model = model;
    modified = true;
  }
  const nested = optionalObject(body.message);
  if (typeof nested.model === "string" && nested.model !== model) {
    body.message = copyExact(nested, { ...nested, model });
    modified = true;
  }
  if (body.response && isPlainObject(body.response)) {
    const respObj = body.response;
    const needsModel = typeof respObj.model === "string" && respObj.model !== model;
    const needsError = source === "responses" && !Object.hasOwn(respObj, "error");
    const needsMetadata = source === "responses" && !Object.hasOwn(respObj, "metadata");
    if (needsModel || needsError || needsMetadata) {
      body.response = copyExact(respObj, {
        ...respObj,
        ...(needsModel ? { model } : {}),
        ...(needsError ? { error: null } : {}),
        ...(needsMetadata ? { metadata: {} } : {}),
      });
      modified = true;
    }
  }
  return !modified && isCanonicalPassthroughWire(event)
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
  getCreated?: () => number,
) {
  const observedDetails = new Set<(typeof chatUsageDetails)[number][2]>();
  const writes = cachePartition?.writes;
  const configured = [
    ...openAIIncludedCacheWritePaths.map((path) => [path, "cache_write_tokens"] as const),
    ...openAILongCacheWritePaths.map((path) => [path, "cache_write_12h_tokens"] as const),
    ...(writes?.total_fields ?? []).map((path) => [path, "cache_write_tokens"] as const),
    [writes?.ttl_5m_field, "cache_write_5m_tokens"],
    [writes?.ttl_1h_field, "cache_write_1h_tokens"],
  ] as const;
  const observedWrites = new Map<
    string,
    | "cache_write_tokens"
    | "cache_write_5m_tokens"
    | "cache_write_1h_tokens"
    | "cache_write_12h_tokens"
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
      const cacheUpdates: [readonly string[], unknown][] = [];
      const nativeUsage = observedWrites.size > 0 ? publicUsage(usage, "messages") : {};
      const writeDetails = optionalObject(nativeUsage.cache_creation);
      const cacheValues = {
        cache_write_tokens: nativeUsage.cache_creation_input_tokens,
        cache_write_5m_tokens: writeDetails.ephemeral_5m_input_tokens,
        cache_write_1h_tokens: writeDetails.ephemeral_1h_input_tokens,
        cache_write_12h_tokens:
          usage?.cache_write_12h_tokens === undefined
            ? undefined
            : optionalObject(
                optionalObject(publicUsage(usage, "chat").prompt_tokens_details)
                  .cache_write_tokens_details,
              ).ttl_12h_tokens,
      };
      for (const [path, metric] of observedWrites) {
        const parts = assertSafeFieldPath(path);
        const prior = readUsageQuantity(
          optionalObject(getAtPath(reported, parts.slice(0, -1))),
          parts.at(-1)!,
          metric,
        );
        if (prior === usage?.[metric]) continue;
        cacheUpdates.push([parts, usage?.[metric] === undefined ? undefined : cacheValues[metric]]);
      }
      const missingDetails = chatUsageDetails.some(
        ([group, key, metric]) =>
          (observedDetails.has(metric) || usage?.[metric] !== undefined) &&
          readUsageQuantity(optionalObject(reported[group]), key, metric) !== usage?.[metric],
      );
      const missingPartition =
        cachePartition?.miss_field && !writes && usage?.cached_input_tokens === undefined;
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
          ? !pending.complete ||
            (missingPartition &&
              (reported.total_tokens === null || reported.total_tokens === undefined)) ||
            missingDetails ||
            staleCounts ||
            cacheUpdates.length > 0
          : !nativeFinalUsage)
      ) {
        const base = pending?.body ?? identity ?? {};
        const metered = publicUsage(usage, "chat");
        const merged = copyExact(reported, { ...reported, ...metered });
        for (const key of ["prompt_tokens_details", "completion_tokens_details"]) {
          const original = optionalObject(reported[key]);
          const details = copyExact(original, { ...original, ...optionalObject(metered[key]) });
          if (missingPartition) {
            if (key === "prompt_tokens_details") delete details.cached_tokens;
            if (key === "completion_tokens_details" && usage.reasoning_tokens === undefined)
              delete details.reasoning_tokens;
          }
          if (Object.keys(details).length) merged[key] = details;
          else delete merged[key];
        }
        for (const [parts, value] of cacheUpdates) {
          if (value === undefined) deleteAtPath(merged, parts);
          else setAtPath(merged, parts, value);
        }
        usageFrame = encodeSSE(
          copyExact(base, {
            ...base,
            model,
            object: "chat.completion.chunk",
            created:
              typeof base.created === "number" && Number.isFinite(base.created)
                ? base.created
                : (getCreated?.() ?? Math.floor(Date.now() / 1000)),
            choices: [],
            usage: merged,
          }),
        );
      } else if (pending) {
        usageFrame = encodeSameProtocolEvent(
          "chat",
          model,
          true,
          pending.event,
          pending.body,
          undefined,
          { chatCreated: getCreated?.() },
        );
      }
      const done = encodeSSE("[DONE]");
      return usageFrame ? [usageFrame, done] : [done];
    },
  };
}
