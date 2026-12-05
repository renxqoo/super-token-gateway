import {
  createCitationTitleRewrites,
  mapChatResponseCitationTitles,
  mapResponsesCitationTitles,
} from "../citation-moderation.ts";
import { isConversationalOperation } from "@gateway/plugin-engine";
import { GatewayError, object, optionalObject } from "@gateway/contracts";
import { formatAtomsToDecimal, type Usage } from "@gateway/kernel";
import {
  adaptMinimaxSpeechResponse,
  applyResponseTransforms,
  countImageArtifacts,
  evaluateErrorRules,
  extractUpstreamTaskId,
  invokeWasmProviderResponse,
  mergeUsageWithAliases,
  WasmCapacityError,
  WasmPluginFaultError,
  type MatchedProviderError,
} from "@gateway/plugin-engine";
import {
  assertSuccessfulResponse,
  copyExact,
  decodeResponse,
  encodeResponse,
  extractFinalUsage,
  formatProtocolError,
  parseProviderJson,
  providerUsageTotal,
  stringifyExact,
  usageTotalConflict,
  usageTotalConflicts,
  validateUsageObject,
} from "@gateway/protocol";
import { fastUuid } from "../proxy-state.ts";
import {
  extractResponseText,
  hasGeneratedResponseOutput,
  replaceResponseText,
} from "../upstream-content.ts";
import { isReviewedOperation } from "../upstream-stream.ts";
import {
  channelJsonHeaders,
  channelResponseHeaders,
  responseHeaders,
  sanitizeHttpErrorStatus,
  upstreamFailure,
} from "./http.ts";
import { readResponseBytesFast, utf8FatalDecoder } from "./body.ts";
import { classifyPluginBlock } from "./policy.ts";
import { buildUsageForOperation } from "./usage.ts";
import type { InferenceResources } from "./resources.ts";
import type { AttemptResponse, RetryAttempt } from "./attempt-response.ts";

function invalidVideoTask(): GatewayError {
  return new GatewayError(502, "invalid_upstream_task", "Provider omitted a valid video task ID");
}

export async function handleUnaryResponse(
  context: AttemptResponse,
): Promise<Response | RetryAttempt> {
  const {
    request: {
      c,
      deps,
      snap,
      operation,
      requestId,
      trace,
      billingAccount,
      model,
      clientBody,
      includeUsageCost,
    },
    resources,
    telemetry,
    accounting,
    attempt,
    candidate: cand,
    customer: candBilling,
    prepared,
    pluginSignal,
    upstreamResp,
    fastResult,
    upstreamStatus,
    upstreamContentType,
    isUpstreamJson,
    isFakeJsonOnStream,
    latencyMs,
    authorizedImages,
    preRequestAudit,
    settle,
    rejectedOutcome,
    releaseBackups,
    releaseProbe,
    completeProbe,
    observeAttemptFailure,
    observeAttemptSuccess,
    describeFailure,
  } = context;
  const provider = prepared.resolvedProvider;
  const asyncTaskConfig =
    operation === "videos" && deps.asyncTasks ? provider.config.async_task_config : undefined;
  telemetry.setStage("response_body");
  const allowClientAbortGrace = attempt.hasPostDispatchGrace;
  let postResponse: ReturnType<InferenceResources["link"]> | undefined;
  const getPostResponseSignal = () => {
    postResponse ??= resources.link(
      allowClientAbortGrace ? [pluginSignal] : [c.req.raw.signal, pluginSignal],
    );
    return postResponse.signal;
  };
  try {
    if (allowClientAbortGrace ? resources.serverInterrupted() : resources.interrupted()) {
      throw allowClientAbortGrace
        ? resources.serverAdmissionError(resources.quotaLost())
        : resources.admissionError(resources.quotaLost());
    }
    let respBytes: Uint8Array;
    try {
      if (fastResult.fast) {
        if (attempt.aborted) throw attempt.reason ?? new Error("Upstream request aborted");
        if (fastResult.body.byteLength > deps.config.maxBodyBytes) {
          throw new GatewayError(
            413,
            "body_too_large",
            "Payload exceeds the configured size limit",
          );
        }
        respBytes = fastResult.body;
      } else {
        respBytes = await readResponseBytesFast(
          upstreamResp!,
          deps.config.maxBodyBytes,
          attempt.signal(),
          deps.transport.bufferedBody(upstreamResp!),
        );
      }
    } catch (error) {
      if (c.req.raw.signal.aborted && attempt.aborted && !(error instanceof GatewayError)) {
        throw new GatewayError(499, "client_aborted", "Client disconnected");
      }
      if (c.req.raw.signal.aborted || pluginSignal.aborted || resources.interrupted(true)) {
        throw error;
      }
      if (error instanceof GatewayError && error.code === "body_too_large") {
        telemetry.noteRoutingOutcome("rejected");
        throw new GatewayError(
          502,
          "invalid_upstream",
          "Upstream response exceeds the configured size limit",
        );
      }
      const failure = upstreamFailure(error, attempt.aborted);
      telemetry.recordAttemptFailure(failure.diagnosticCode);
      deps.metrics.recordUpstreamError(cand.channel.name, failure.metricKind);
      observeAttemptFailure("retryable", undefined, latencyMs);
      completeProbe();
      throw failure.error;
    }
    telemetry.observeRoutingUnaryBody();
    attempt.finishExchange();
    pluginSignal.throwIfAborted();

    if (!isUpstreamJson) {
      releaseBackups();
      if (asyncTaskConfig) {
        throw invalidVideoTask();
      }
      const usage = buildUsageForOperation(
        operation,
        candBilling.price,
        cand.costPrice,
        undefined,
        undefined,
        undefined,
        candBilling.customerSnapshot,
        candBilling.supplierSnapshot,
        candBilling.meteredAllowedHostedTools,
      );
      if (!usage) {
        await accounting.finalizeHold("unknown");
        throw new GatewayError(
          502,
          "invalid_upstream_usage",
          "Non-JSON response requires character or request pricing basis",
        );
      }
      const headers = channelResponseHeaders(requestId, trace, cand.channel, {
        "content-type": upstreamContentType,
      });
      telemetry.noteRoutingOutcome("complete");
      await settle({
        usage,
        plugin_audit: preRequestAudit,
        charge_policy: "CHARGE_CUSTOMER",
        moderation_blocked: false,
        allowAfterClientAbort: allowClientAbortGrace,
      });
      pluginSignal.throwIfAborted();
      observeAttemptSuccess(latencyMs);
      completeProbe();
      if (c.req.raw.signal.aborted) {
        telemetry.emitAccessLog(499, "client_aborted");
        return new Response(null, { status: 499 });
      }
      telemetry.emitAccessLog(200, null);
      return new Response(respBytes as BodyInit, {
        status: 200,
        headers,
      });
    }

    let rawJson: Record<string, unknown>;
    try {
      rawJson = object(parseProviderJson(utf8FatalDecoder.decode(respBytes)));
    } catch (error) {
      telemetry.recordAttemptFailure("invalid_upstream");
      if (error instanceof TypeError) {
        throw new GatewayError(502, "invalid_upstream_json", "Provider returned invalid UTF-8");
      }
      throw error;
    }
    let wasmResponse: Awaited<ReturnType<typeof invokeWasmProviderResponse>> | undefined;
    if (provider.kind === "WASM" && provider.config.hooks.includes("adapt_response")) {
      const headers = fastResult.fast ? fastResult.headers : fastResult.response.headers;
      try {
        wasmResponse = await invokeWasmProviderResponse({
          executor: deps.wasmExecutor,
          plugin: provider.plugin,
          config: provider.config,
          tenantId: billingAccount.id,
          signal: getPostResponseSignal(),
          ...(deps.config.pluginSigningPublicKeyPem
            ? { signingPublicKeyPem: deps.config.pluginSigningPublicKeyPem }
            : {}),
          input: {
            operation,
            upstream_model: cand.route.upstream_model,
            client_protocol: isConversationalOperation(operation) ? operation : null,
            status: upstreamStatus,
            headers: headers instanceof Headers ? Object.fromEntries(headers) : { ...headers },
            body: rawJson,
          },
        });
      } catch (err) {
        pluginSignal.throwIfAborted();
        releaseBackups();
        await accounting.finalizeHold("unknown");
        if (allowClientAbortGrace ? resources.serverInterrupted() : resources.interrupted()) {
          releaseProbe();
          throw allowClientAbortGrace
            ? resources.serverAdmissionError(resources.quotaLost())
            : resources.admissionError(resources.quotaLost());
        }
        if (err instanceof WasmCapacityError) {
          releaseProbe();
          throw new GatewayError(503, "provider_capacity_unavailable", err.message);
        }
        if (err instanceof WasmPluginFaultError) {
          releaseProbe();
          throw new GatewayError(502, "provider_plugin_fault", err.message);
        }
        observeAttemptFailure("retryable", undefined, latencyMs);
        completeProbe();
        throw new GatewayError(
          502,
          "provider_adapter_failed",
          err instanceof Error ? err.message : "WASM provider adapt_response failed",
        );
      }

      if (wasmResponse.retry_kind) {
        return await handleLogicalError(
          {
            retry_kind: wasmResponse.retry_kind,
            ...(wasmResponse.status !== undefined && { http_status: wasmResponse.status }),
            ...(wasmResponse.error_message !== undefined && {
              message: wasmResponse.error_message,
            }),
            ...(wasmResponse.retry_after_ms !== undefined && {
              retry_after_ms: wasmResponse.retry_after_ms,
            }),
          },
          rawJson,
          true,
        );
      }
    } else if (prepared.mergedOverrides.error_rules.length > 0) {
      const matched = evaluateErrorRules(
        upstreamStatus,
        rawJson,
        prepared.mergedOverrides.error_rules,
      );
      if (matched) return await handleLogicalError(matched, rawJson, false);
    }

    releaseBackups();
    if (isFakeJsonOnStream) {
      await accounting.finalizeHold("unknown");
      throw new GatewayError(
        502,
        "invalid_upstream",
        "Upstream returned JSON body instead of event stream",
      );
    }
    const { response_transforms, usage_aliases } = prepared.mergedOverrides;
    let responseModified = Boolean(wasmResponse || response_transforms.length > 0);
    const adaptedJson = wasmResponse
      ? (wasmResponse.body ?? rawJson)
      : response_transforms.length > 0
        ? applyResponseTransforms(rawJson, response_transforms)
        : rawJson;

    const upstreamTaskId =
      operation === "videos" && deps.asyncTasks
        ? extractUpstreamTaskId(adaptedJson, asyncTaskConfig ?? null)
        : null;
    if (asyncTaskConfig && !upstreamTaskId) throw invalidVideoTask();

    let rawUsage: Usage | undefined;
    try {
      if (wasmResponse?.usage !== undefined) {
        rawUsage = validateUsageObject(wasmResponse.usage);
      } else if (prepared.usageDialect !== "custom") {
        rawUsage = extractFinalUsage(
          wasmResponse ? rawJson : adaptedJson,
          prepared.usageDialect,
          prepared.mergedOverrides.usage_cache_partition,
        );
      }
      if (!wasmResponse && usage_aliases.length > 0) {
        rawUsage = mergeUsageWithAliases(rawUsage, adaptedJson, usage_aliases);
        if (usageTotalConflicts(rawUsage, providerUsageTotal(adaptedJson, prepared.usageDialect)))
          throw usageTotalConflict(prepared.usageDialect);
      }
    } catch (err) {
      await accounting.finalizeHold("unknown");
      observeAttemptFailure("retryable", undefined, latencyMs);
      completeProbe();
      throw err;
    }

    let clientJson: Record<string, unknown>;
    if (
      wasmResponse?.body === undefined &&
      isConversationalOperation(operation) &&
      prepared.upstreamProtocol &&
      prepared.upstreamProtocol !== operation
    ) {
      const completion = decodeResponse(
        adaptedJson,
        prepared.upstreamProtocol,
        prepared.usageDialect,
        rawUsage ?? null,
        prepared.mergedOverrides.chatReasoningPath,
        prepared.thinkingDisplay,
      );
      clientJson = encodeResponse(completion, operation, model.name);
      responseModified = true;
    } else {
      if (isReviewedOperation(operation)) assertSuccessfulResponse(adaptedJson, operation);
      clientJson = wasmResponse ? copyExact(adaptedJson, { ...adaptedJson }) : adaptedJson;
      if (typeof clientJson.model === "string" && clientJson.model !== model.name) {
        clientJson.model = model.name;
        responseModified = true;
      }
    }

    if (
      rawUsage?.output_tokens === "0" &&
      isReviewedOperation(operation) &&
      hasGeneratedResponseOutput(
        adaptedJson,
        wasmResponse?.body === undefined ? (prepared.upstreamProtocol ?? operation) : operation,
        prepared.mergedOverrides.chatReasoningPath,
      )
    ) {
      await accounting.finalizeHold("unknown");
      throw new GatewayError(
        502,
        "usage_alias_conflict",
        "Final zero usage conflicts with response content",
      );
    }

    const speechAudio =
      operation === "speech" && prepared.mergedOverrides.media_dialect === "minimax"
        ? adaptMinimaxSpeechResponse(clientBody, clientJson)
        : null;
    const imageEntries =
      operation === "images" || operation === "image_edits"
        ? Array.isArray(clientJson.data)
          ? clientJson.data
          : Array.isArray(optionalObject(clientJson.data).image_urls)
            ? (optionalObject(clientJson.data).image_urls as unknown[])
            : undefined
        : undefined;
    const usage = buildUsageForOperation(
      operation,
      candBilling.price,
      cand.costPrice,
      rawUsage,
      imageEntries ? countImageArtifacts(imageEntries) : undefined,
      authorizedImages,
      candBilling.customerSnapshot,
      candBilling.supplierSnapshot,
      candBilling.meteredAllowedHostedTools,
    );
    if (!usage) {
      await accounting.finalizeHold("unknown");
      observeAttemptFailure("retryable", undefined, latencyMs);
      completeProbe();
      throw new GatewayError(502, "invalid_upstream_usage", "Upstream omitted usage metadata");
    }
    telemetry.noteRoutingOutcome("complete");

    let block:
      | (ReturnType<typeof classifyPluginBlock> & {
          rule: string;
          chargePolicy: "CHARGE_CUSTOMER" | "PLATFORM_ABSORB";
        })
      | undefined;
    let allAudit = preRequestAudit;

    if (
      cand.route.plugin_pipeline.length > 0 &&
      isReviewedOperation(operation) &&
      deps.pluginEngine.hasActiveHook("on_response", cand.route.plugin_pipeline, snap.plugins)
    ) {
      const respText = extractResponseText(
        clientJson,
        operation,
        prepared.mergedOverrides.chatReasoningPath,
      );
      const review = (text: string) =>
        deps.pluginEngine.runUnary(
          "on_response",
          cand.route.plugin_pipeline,
          snap.plugins,
          {
            request_id: requestId,
            billing_account_id: billingAccount.id,
            model: model.name,
            operation,
          },
          text,
          getPostResponseSignal(),
        );
      let postRes = await review(respText);
      const audit = [...preRequestAudit, ...postRes.audit];
      const mapTitles =
        operation === "chat"
          ? mapChatResponseCitationTitles
          : operation === "responses"
            ? mapResponsesCitationTitles
            : undefined;
      const titleRewrites = createCitationTitleRewrites();
      const titles = new Set<string>();
      if (!postRes.blocked) mapTitles?.(clientJson, (title) => (titles.add(title), title));
      if (!postRes.blocked && postRes.text !== respText) {
        clientJson = replaceResponseText(
          clientJson,
          operation,
          respText,
          postRes.text,
          requestId,
          prepared.mergedOverrides.chatReasoningPath,
        );
        responseModified = true;
      }
      let titleGrowthLimit: number | undefined;
      for (const title of titles) {
        const reviewed = await review(title);
        audit.push(...reviewed.audit);
        if (reviewed.blocked) {
          postRes = reviewed;
          break;
        }
        if (reviewed.text !== title) {
          if (titleGrowthLimit === undefined) {
            mapTitles?.(clientJson, titleRewrites.collect);
            titleGrowthLimit = Math.max(
              0,
              deps.config.maxBodyBytes - Buffer.byteLength(stringifyExact(clientJson)),
            );
          }
          titleRewrites.approve(title, reviewed.text, titleGrowthLimit);
        }
      }
      allAudit = audit;
      if (postRes.blocked) {
        const decision = classifyPluginBlock(
          postRes.outcome_kind,
          postRes.http_status,
          postRes.safe_message,
        );
        block = {
          ...decision,
          rule: postRes.rule_code ?? decision.code,
          chargePolicy: decision.isContentDecision ? postRes.charge_policy : "PLATFORM_ABSORB",
        };
        if (decision.isContentDecision) telemetry.moderationBlocked();
      }
      if (!postRes.blocked && titleRewrites.changed && mapTitles) {
        clientJson = mapTitles(clientJson, titleRewrites.replace);
        responseModified = true;
      }
    }

    const headers = block
      ? channelResponseHeaders(requestId, trace, cand.channel, {
          ...block.extraHeaders,
          ...(prepared.droppedFields.length > 0
            ? { "x-gateway-dropped-fields": prepared.droppedFields.join(",") }
            : {}),
        })
      : channelJsonHeaders(requestId, trace, cand.channel, prepared.droppedFields);
    const commitRes = await settle({
      usage,
      plugin_audit: allAudit,
      charge_policy: block?.chargePolicy ?? "CHARGE_CUSTOMER",
      moderation_blocked: block !== undefined,
      allowAfterClientAbort: allowClientAbortGrace,
      ...(upstreamTaskId
        ? {
            async_task: {
              id: `vid_${fastUuid().replaceAll("-", "")}`,
              upstream_task_id: upstreamTaskId,
              provider_plugin_id: provider.plugin_id,
              result_json: clientJson,
            },
          }
        : {}),
    });
    if (block && !block.isContentDecision) {
      deps.metrics.recordPlatformAbsorb(billingAccount.id, commitRes.supplier_cost_atoms);
    }

    if (upstreamTaskId) {
      const taskId = commitRes.async_task_id;
      if (!taskId) {
        throw new GatewayError(503, "ledger_commit_failed", "Ledger could not confirm video task");
      }
      clientJson = copyExact(clientJson, {
        ...clientJson,
        gateway_task_id: taskId,
        ...(typeof clientJson.id !== "string" ? { id: taskId } : {}),
      });
      responseModified = true;
    }

    const costDecimal =
      typeof commitRes?.customer_atoms === "string"
        ? formatAtomsToDecimal(commitRes.customer_atoms)
        : undefined;
    if (costDecimal !== undefined) {
      headers["x-gateway-cost-decimal"] = costDecimal;
      headers["x-gateway-cost-currency"] = billingAccount.currency;
    }
    if (includeUsageCost && !block && costDecimal !== undefined) {
      const existingUsage = optionalObject(clientJson.usage);
      clientJson = copyExact(clientJson, {
        ...clientJson,
        usage: {
          ...existingUsage,
          cost: Number(costDecimal),
          cost_decimal: costDecimal,
          currency: billingAccount.currency,
        },
      });
      responseModified = true;
    }

    const responseId = typeof clientJson.id === "string" && clientJson.id ? clientJson.id : null;
    telemetry.setResponseId(responseId);
    const outTokens = Number(usage.output_tokens ?? 0);
    if (outTokens > 0 && latencyMs > 0) {
      deps.router.recordThroughput(cand.channel.id, outTokens, latencyMs);
    }

    pluginSignal.throwIfAborted();
    observeAttemptSuccess(latencyMs);
    completeProbe();
    if (c.req.raw.signal.aborted) {
      telemetry.emitAccessLog(499, "client_aborted");
      return new Response(null, { status: 499 });
    }
    if (block) {
      telemetry.emitAccessLog(block.status, block.rule);
      return c.json(
        formatProtocolError(
          operation,
          block.status,
          block.code,
          block.message,
          requestId,
          block.rule ? { rule_code: block.rule } : undefined,
        ),
        block.status as 400,
        headers,
      );
    }
    telemetry.emitAccessLog(200, null);
    if (speechAudio) {
      headers["content-type"] = speechAudio.contentType;
      return new Response(speechAudio.bytes as BodyInit, { status: 200, headers });
    }
    if (respBytes[0] === 0xef && respBytes[1] === 0xbb && respBytes[2] === 0xbf) {
      respBytes = respBytes.subarray(3);
    }
    return new Response(responseModified ? stringifyExact(clientJson) : (respBytes as BodyInit), {
      status: 200,
      headers,
    });
  } finally {
    attempt.dispose();
    postResponse?.dispose();
  }

  async function handleLogicalError(
    logical: MatchedProviderError,
    body: Record<string, unknown>,
    fromWasm: boolean,
  ): Promise<Response | RetryAttempt> {
    const { retry_kind, http_status, message, retry_after_ms, execution } = logical;
    if (operation === "videos" && execution === "NOT_EXECUTED") {
      resources.setVideoAdmissionRetained(false);
    }
    const failure = `logical_${retry_kind}`;
    telemetry.recordAttemptFailure(failure, retry_kind, describeFailure?.(body));
    const outcome = rejectedOutcome(execution === "NOT_EXECUTED");
    if (retry_kind === "client_error") {
      releaseProbe();
      releaseBackups();
      await accounting.finishFailedRequest();
      if (c.req.raw.signal.aborted) {
        telemetry.emitAccessLog(499, "client_aborted");
        return new Response(null, { status: 499 });
      }
      const status = fromWasm ? sanitizeHttpErrorStatus(http_status) : (http_status ?? 400);
      telemetry.emitAccessLog(status, "upstream_client_error");
      return c.json(
        formatProtocolError(
          operation,
          status,
          "upstream_client_error",
          message ?? "Upstream rejected request",
          requestId,
        ),
        status as 400,
        responseHeaders(requestId, trace),
      );
    }

    deps.metrics.recordUpstreamError(cand.channel.name, failure);
    observeAttemptFailure(retry_kind, retry_after_ms, latencyMs);
    completeProbe();
    const fallbackStatus = retry_kind === "rate_limit" ? 429 : 502;
    return {
      outcome,
      error: new GatewayError(
        fromWasm
          ? sanitizeHttpErrorStatus(http_status, fallbackStatus)
          : (http_status ?? fallbackStatus),
        retry_kind === "rate_limit"
          ? "upstream_rate_limited"
          : retry_kind === "auth_error"
            ? "upstream_auth_error"
            : "upstream_error",
        message ?? "Upstream logical error",
      ),
    };
  }
}
