import { ModelError } from "../values/errors.ts";
import { isConversationalOperation, type Operation, type Usage } from "../values/vocabulary.ts";
import type { PreparedUpstreamRequest } from "../payload.ts";
import { decodeProviderBinaryResponse } from "./binary-response.ts";
import {
  assertSuccessfulResponse,
  decodeResponse,
  encodeResponse,
  normalizeSameProtocolUnaryResponse,
} from "../protocol/response.ts";
import { hasGeneratedResponseOutput, isReviewedOperation } from "../protocol/review-response.ts";
import {
  completeFinalTokenUsage,
  extractFinalUsage,
  providerUsageTotal,
  usageTotalConflict,
  usageTotalConflicts,
} from "../protocol/usage.ts";
import {
  applyResponseTransforms,
  classifyProviderResponseError,
  evaluateErrorRules,
  mergeUsageWithAliases,
  type MatchedProviderError,
} from "./declarative.ts";

type Inspection = { error: MatchedProviderError | null };

export function inspectProviderUnaryResponse(
  prepared: PreparedUpstreamRequest,
  raw: {
    status: number;
    headers?: Record<string, string> | Headers | undefined;
    body: Record<string, unknown>;
  },
): Inspection {
  const error =
    evaluateErrorRules(raw.status, raw.body, prepared.mergedOverrides.error_rules) ??
    classifyProviderResponseError(raw.status, raw.body);
  return { error };
}

export function createProviderUnaryBody(
  prepared: PreparedUpstreamRequest,
  rawBody: Record<string, unknown>,
  clientBody: Record<string, unknown>,
) {
  const {
    response_transforms: transforms,
    usage_aliases: aliases,
    usage_cache_partition: cachePartition,
    chatReasoningPath,
  } = prepared.mergedOverrides;
  const { upstreamProtocol, usageDialect, thinkingDisplay } = prepared;
  const adaptedBody =
    transforms.length === 0 ? rawBody : applyResponseTransforms(rawBody, transforms);
  const assertUsageTotal = (usage: Usage | undefined) => {
    if (usageTotalConflicts(usage, providerUsageTotal(adaptedBody, usageDialect)))
      throw usageTotalConflict(usageDialect);
  };
  return {
    adaptedBody,
    get reportedTotal() {
      return providerUsageTotal(adaptedBody, usageDialect);
    },
    assertUsageTotal,
    readUsage(): Usage | undefined {
      let usage =
        usageDialect === "custom"
          ? undefined
          : extractFinalUsage(adaptedBody, usageDialect, cachePartition, aliases.length === 0);
      if (aliases.length > 0) {
        usage = mergeUsageWithAliases(usage, adaptedBody, aliases);
        usage = completeFinalTokenUsage(
          usage,
          providerUsageTotal(adaptedBody, usageDialect),
          usageDialect,
        );
        assertUsageTotal(usage);
      }
      return usage;
    },
    render(operation: Operation, model: string, usage: Usage | undefined) {
      let body: Record<string, unknown>;
      let modified = transforms.length > 0;
      if (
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
        body = adaptedBody;
        if (typeof body.model === "string" && body.model !== model) {
          body.model = model;
          modified = true;
        }
        if (normalizeSameProtocolUnaryResponse(operation, body)) {
          modified = true;
        }
      }
      if (
        usage?.output_tokens === "0" &&
        isReviewedOperation(operation) &&
        hasGeneratedResponseOutput(
          adaptedBody,
          upstreamProtocol ?? operation,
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
