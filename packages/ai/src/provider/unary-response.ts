import { ModelError } from "../values/errors.ts";
import { isConversationalOperation, type Operation, type Usage } from "../values/vocabulary.ts";
import type { PreparedUpstreamRequest } from "../payload.ts";
import { decodeProviderBinaryResponse } from "./binary-response.ts";
import { copyExact } from "../protocol/json.ts";
import { assertSuccessfulResponse, decodeResponse, encodeResponse } from "../protocol/response.ts";
import { hasGeneratedResponseOutput, isReviewedOperation } from "../protocol/review-response.ts";
import {
  completeFinalTokenUsage,
  extractFinalUsage,
  providerUsageTotal,
  usageTotalConflict,
  usageTotalConflicts,
  validateUsageObject,
} from "../protocol/usage.ts";
import {
  applyResponseTransforms,
  classifyProviderResponseError,
  evaluateErrorRules,
  mergeUsageWithAliases,
  type MatchedProviderError,
  wasmProviderError,
} from "./declarative.ts";
import {
  hasWasmProviderHook,
  requireWasmHooks,
  type WasmCallContext,
  type WasmProviderResponseOutput,
} from "./resolved.ts";

type Inspection = { error: MatchedProviderError | null; wasm?: WasmProviderResponseOutput };

export function inspectProviderUnaryResponse(
  prepared: PreparedUpstreamRequest,
  operation: Operation,
  upstreamModel: string,
  raw: {
    status: number;
    headers?: Record<string, string> | Headers | undefined;
    body: Record<string, unknown>;
  },
  wasmContext?: () => WasmCallContext,
): Inspection | Promise<Inspection> {
  const provider = prepared.resolvedProvider;
  const error =
    evaluateErrorRules(raw.status, raw.body, prepared.mergedOverrides.error_rules) ??
    classifyProviderResponseError(raw.status, raw.body);
  if (error || !hasWasmProviderHook(provider, "adapt_response")) {
    return { error };
  }
  return (async () => {
    const wasm = await requireWasmHooks(prepared.wasmHooks).adaptResponse(
      {
        operation,
        upstream_model: upstreamModel,
        client_protocol: isConversationalOperation(operation) ? operation : null,
        status: raw.status,
        headers:
          raw.headers instanceof Headers ? Object.fromEntries(raw.headers) : { ...raw.headers },
        body: raw.body,
      },
      wasmContext?.() ?? {},
    );
    return { error: wasmProviderError(wasm), wasm };
  })();
}

export function createProviderUnaryBody(
  prepared: PreparedUpstreamRequest,
  rawBody: Record<string, unknown>,
  clientBody: Record<string, unknown>,
  wasm?: WasmProviderResponseOutput,
) {
  const {
    response_transforms: transforms,
    usage_aliases: aliases,
    usage_cache_partition: cachePartition,
    chatReasoningPath,
  } = prepared.mergedOverrides;
  const { upstreamProtocol, usageDialect, thinkingDisplay } = prepared;
  const adaptedBody = wasm
    ? (wasm.body ?? rawBody)
    : transforms.length === 0
      ? rawBody
      : applyResponseTransforms(rawBody, transforms);
  const usageBody = wasm ? rawBody : adaptedBody;
  const assertUsageTotal = (usage: Usage | undefined) => {
    if (
      wasm?.usage === undefined &&
      usageTotalConflicts(usage, providerUsageTotal(usageBody, usageDialect))
    )
      throw usageTotalConflict(usageDialect);
  };
  return {
    adaptedBody,
    get reportedTotal() {
      return wasm?.usage === undefined ? providerUsageTotal(usageBody, usageDialect) : undefined;
    },
    assertUsageTotal,
    readUsage(): Usage | undefined {
      if (wasm?.usage !== undefined) return validateUsageObject(wasm.usage);
      let usage =
        usageDialect === "custom"
          ? undefined
          : extractFinalUsage(
              usageBody,
              usageDialect,
              cachePartition,
              wasm !== undefined || aliases.length === 0,
            );
      if (!wasm && aliases.length > 0) {
        usage = mergeUsageWithAliases(usage, adaptedBody, aliases);
        usage = completeFinalTokenUsage(
          usage,
          providerUsageTotal(usageBody, usageDialect),
          usageDialect,
        );
        assertUsageTotal(usage);
      }
      return usage;
    },
    render(operation: Operation, model: string, usage: Usage | undefined) {
      let body: Record<string, unknown>;
      let modified = Boolean(wasm || transforms.length > 0);
      if (
        wasm?.body === undefined &&
        isConversationalOperation(operation) &&
        upstreamProtocol &&
        upstreamProtocol !== operation
      ) {
        const completion = decodeResponse(
          adaptedBody,
          upstreamProtocol,
          usageDialect,
          usage ?? null,
          chatReasoningPath,
          thinkingDisplay,
        );
        body = encodeResponse(
          completion,
          operation,
          model,
          undefined,
          prepared.responsesToolBindings,
        );
        modified = true;
      } else {
        if (isReviewedOperation(operation)) assertSuccessfulResponse(adaptedBody, operation);
        body = wasm ? copyExact(adaptedBody, { ...adaptedBody }) : adaptedBody;
        if (typeof body.model === "string" && body.model !== model) {
          body.model = model;
          modified = true;
        }
      }
      if (
        usage?.output_tokens === "0" &&
        isReviewedOperation(operation) &&
        hasGeneratedResponseOutput(
          adaptedBody,
          wasm?.body === undefined ? (upstreamProtocol ?? operation) : operation,
          chatReasoningPath,
          usage,
        )
      )
        throw new ModelError(
          502,
          "usage_alias_conflict",
          "Final zero usage conflicts with response content",
        );
      const binaryResponse = decodeProviderBinaryResponse(
        prepared.mergedOverrides.binary_response,
        operation,
        clientBody,
        body,
      );
      return { body, modified, binaryResponse };
    },
  };
}
