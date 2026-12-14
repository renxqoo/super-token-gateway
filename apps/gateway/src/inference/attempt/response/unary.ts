import { canDeliverPending } from "../../delivery.ts";
import { optionalChatUsage } from "@gateway/ai";
import {
  createProviderUnaryBody,
  inspectProviderUnaryResponse,
  isProviderFailureResponse,
  countImageArtifacts,
  hasProviderResult,
  extractUpstreamTaskId,
  type MatchedProviderError,
  copyExact,
  formatProtocolError,
  parseProviderJson,
  stringifyExact,
  createCitationTitleRewrites,
  extractResponseText,
  isReviewedOperation,
  hasGeneratedResponseOutput,
  mapChatResponseCitationTitles,
  mapResponsesCitationTitles,
  observeUnaryPlaintext,
  type PlaintextStats,
  replaceResponseText,
} from "@gateway/ai";
import { GatewayError } from "@gateway/contracts";
import {
  isImageOperation,
  object,
  optionalObject,
  type Usage,
  ModelError,
} from "@gateway/ai/values";
import { formatAtomsToDecimal } from "@gateway/kernel";
import {
  channelJsonHeaders,
  channelResponseHeaders,
  classifyPluginBlock,
  responseHeaders,
  upstreamFailure,
  upstreamRejection,
} from "./http.ts";
import { observeLogicalRejection } from "./logical-rejection.ts";
import { readResponseBytesFast } from "./body.ts";
import { utf8FatalDecoder } from "../../body.ts";
import type { AttemptAdmission, AttemptContext, RetryAttempt } from "../host.ts";
import { localFaultError, respondClientAborted } from "../outcome.ts";
import { resolveConversationUsage } from "./stream-settlement.ts";
import { enableStreamTokenizer, estimateStreamTokens } from "./stream-tokenizer.ts";

function invalidVideoTask(): GatewayError {
  return new GatewayError(502, "invalid_upstream_task", "Provider omitted a valid video task ID");
}

export async function handleUnaryResponse(
  context: AttemptContext,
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
    pricing,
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
    channel,
    describeFailure,
    observeResponse,
  } = context;
  const provider = prepared.resolvedProvider;
  const asyncTaskConfig =
    operation === "videos" && deps.asyncTasks ? provider.config.async_task_config : undefined;
  telemetry.setStage("response_body");
  const allowClientAbortGrace = attempt.hasPostDispatchGrace;
  let postResponse: ReturnType<AttemptAdmission["link"]> | undefined;
  const getPostResponseSignal = () => {
    postResponse ??= resources.link(
      allowClientAbortGrace ? [pluginSignal] : [c.req.raw.signal, pluginSignal],
    );
    return postResponse.signal;
  };
  const assertDeliveryAllowed = () => {
    if (resources.serverInterrupted(true)) {
      throw resources.serverAdmissionError(resources.quotaLost(true));
    }
  };
  try {
    if (allowClientAbortGrace ? resources.serverInterrupted() : resources.interrupted()) {
      throw allowClientAbortGrace
        ? resources.serverAdmissionError(resources.quotaLost())
        : resources.admissionError(resources.quotaLost());
    }
    let respBytes: Uint8Array;
    const noteBodyLimit = (bytes: number, source: "body" | "header") => {
      telemetry.observeAttempt({
        response_body_limit: {
          limit_bytes: deps.config.maxBodyBytes,
          ...(source === "body" ? { observed_bytes_at_least: bytes } : { declared_bytes: bytes }),
        },
      });
    };
    try {
      if (fastResult.fast) {
        if (attempt.aborted) throw attempt.reason ?? new Error("Upstream request aborted");
        if (fastResult.body.byteLength > deps.config.maxBodyBytes) {
          noteBodyLimit(fastResult.body.byteLength, "body");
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
          noteBodyLimit,
        );
      }
    } catch (error) {
      if (c.req.raw.signal.aborted && attempt.aborted && !(error instanceof ModelError)) {
        throw new GatewayError(499, "client_aborted", "Client disconnected");
      }
      if (c.req.raw.signal.aborted || pluginSignal.aborted) {
        throw error;
      }
      if (resources.serverInterrupted(true)) {
        throw resources.serverAdmissionError(resources.quotaLost(true));
      }
      if (error instanceof ModelError && error.code === "body_too_large") {
        telemetry.observeAttempt({
          response_body_limit: { limit_bytes: deps.config.maxBodyBytes },
        });
        telemetry.observeGatewayError(
          "response_body_limit",
          "Upstream response exceeds the configured size limit",
        );
        telemetry.noteRoutingOutcome("rejected");
        throw new GatewayError(
          502,
          "invalid_upstream",
          "Upstream response exceeds the configured size limit",
        );
      }
      const failure = upstreamFailure(error, attempt.aborted);
      telemetry.setFailureKind?.(attempt.aborted ? "first_content_timeout" : "stream_interrupted");
      telemetry.recordAttemptFailure(failure.diagnosticCode);
      deps.metrics.recordUpstreamError(cand.channel.name, failure.metricKind);
      deps.healthCollector?.recordAttemptOutcome({
        channelId: cand.channel.id,
        model: model.name,
        success: false,
        failureKind: attempt.aborted ? "first_content_timeout" : "stream_interrupted",
      });
      context.request.state?.adaptiveRouting?.observeChannel(cand.channel.id, false);
      channel.fail("retryable", undefined, latencyMs);
      throw failure.error;
    }
    telemetry.observeAttempt({ response_body_complete: true });
    telemetry.observeRoutingUnaryBody();
    attempt.finishExchange();
    pluginSignal.throwIfAborted();

    if (!isUpstreamJson) {
      telemetry.observeAttempt({ terminal_event: "response_body" });
      releaseBackups();
      if (asyncTaskConfig) {
        throw invalidVideoTask();
      }
      const usage = pricing.usageForOperation(undefined, undefined, undefined);
      if (!usage) {
        telemetry.observeAttempt({ billing_usage: { status: "missing" } });
        telemetry.observeGatewayError(
          "invalid_upstream_usage",
          "Non-JSON response requires character or request pricing basis",
          "usage",
        );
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
      telemetry.observeAttempt({ billing_usage: { status: "complete", source: "observed" } });
      await settle({
        usage,
        noBusinessOutput: !hasProviderResult(operation, respBytes, upstreamContentType),
        plugin_audit: preRequestAudit,
        charge_policy: "CHARGE_CUSTOMER",
        moderation_blocked: false,
        allowAfterClientAbort: allowClientAbortGrace,
      });
      pluginSignal.throwIfAborted();
      channel.succeed(latencyMs);
      if (c.req.raw.signal.aborted) return respondClientAborted(telemetry);
      assertDeliveryAllowed();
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
    observeResponse(rawJson);
    const inspected = inspectProviderUnaryResponse(
      prepared,
      operation,
      cand.route.upstream_model,
      {
        status: upstreamStatus,
        headers: fastResult.fast ? fastResult.headers : fastResult.response.headers,
        body: rawJson,
      },
      () => ({ tenantId: billingAccount.id, signal: getPostResponseSignal() }),
    );
    const outcome =
      "then" in inspected
        ? await inspected.catch(async (err: unknown) => {
            pluginSignal.throwIfAborted();
            releaseBackups();
            await accounting.finalizeHold("unknown");
            if (allowClientAbortGrace ? resources.serverInterrupted() : resources.interrupted()) {
              channel.release();
              throw allowClientAbortGrace
                ? resources.serverAdmissionError(resources.quotaLost())
                : resources.admissionError(resources.quotaLost());
            }
            const localFault = localFaultError(err);
            if (localFault) {
              channel.release();
              throw localFault;
            }
            channel.fail("retryable", undefined, latencyMs);
            throw new GatewayError(
              502,
              "provider_adapter_failed",
              err instanceof Error ? err.message : "WASM provider adapt_response failed",
            );
          })
        : inspected;
    if (outcome.error) return await handleLogicalError(outcome.error, rawJson);

    releaseBackups();
    const source = prepared.upstreamProtocol ?? operation;
    const wasmBody = outcome.wasm?.body;
    if (wasmBody && wasmBody !== rawJson)
      observeResponse(wasmBody, undefined, undefined, operation);
    if (isProviderFailureResponse(rawJson, source)) {
      return rejectUnclassifiedProviderFailure(rawJson);
    }
    const unary = createProviderUnaryBody(prepared, rawJson, clientBody, outcome.wasm);
    if (
      unary.adaptedBody !== rawJson &&
      isProviderFailureResponse(unary.adaptedBody, wasmBody === undefined ? source : operation)
    ) {
      if (wasmBody === undefined) observeResponse(unary.adaptedBody, undefined, undefined, source);
      return rejectUnclassifiedProviderFailure(rawJson);
    }
    if (isFakeJsonOnStream) {
      await accounting.finalizeHold("unknown");
      throw new GatewayError(
        502,
        "invalid_upstream",
        "Upstream returned JSON body instead of event stream",
      );
    }
    const upstreamTaskId =
      operation === "videos" && deps.asyncTasks
        ? extractUpstreamTaskId(unary.adaptedBody, asyncTaskConfig ?? null)
        : null;
    if (asyncTaskConfig && !upstreamTaskId) throw invalidVideoTask();

    let rawUsage: Usage | undefined;
    try {
      rawUsage = unary.readUsage();
    } catch (err) {
      if (err instanceof ModelError) {
        telemetry.observeAttempt({
          billing_usage: { status: err.code === "usage_alias_conflict" ? "conflict" : "invalid" },
        });
        telemetry.observeGatewayError(err.code, undefined, "usage");
      }
      await accounting.finalizeHold("unknown");
      channel.fail("retryable", undefined, latencyMs);
      throw err;
    }

    let clientJson: Record<string, unknown>;
    let responseModified: boolean;
    let binaryResponse: ReturnType<typeof unary.render>["binaryResponse"];
    try {
      const rendered = unary.render(operation, model.name, rawUsage);
      clientJson = rendered.body;
      responseModified = rendered.modified;
      binaryResponse = rendered.binaryResponse;
    } catch (err) {
      if (err instanceof ModelError && err.code === "usage_alias_conflict") {
        telemetry.observeAttempt({ billing_usage: { status: "conflict" } });
        telemetry.observeGatewayError(err.code, undefined, "usage");
        await accounting.finalizeHold("unknown");
      }
      throw err;
    }

    let usage: Usage | null;
    let estimatedUsage: Awaited<ReturnType<typeof resolveConversationUsage>> = null;
    const imageResponse = isImageOperation(operation);
    let imageCount: number | undefined;
    try {
      if (imageResponse) imageCount = countImageArtifacts(clientJson.data);
      const violation = pricing.observeBoundUsage?.(rawUsage);
      if (violation) await violation;
      usage = pricing.usageForOperation(rawUsage, imageCount, authorizedImages);
      const protocol = prepared.upstreamProtocol;
      const shadow =
        context.candidate.route.adapter_overrides?.tokenizer?.mode === "shadow" &&
        deps.metrics.isAccessLogEnabled;
      const estimate =
        !usage && !pricing.observeBoundUsage && deps.config.streamEstimatedSettlement !== false;
      if (protocol && (estimate || shadow)) {
        const stats: PlaintextStats = { asciiChars: 0, nonAsciiChars: 0, chunks: 0 };
        enableStreamTokenizer(context, stats);
        const captured = observeUnaryPlaintext(
          stats,
          protocol,
          rawJson,
          prepared.mergedOverrides.chatReasoningPath,
        );
        if (!captured) stats.capture?.invalidate();
        const evidence = {
          usage: rawUsage,
          finalOutputUsage: rawUsage?.output_tokens !== undefined,
          validateUsage: unary.assertUsageTotal,
          ...(shadow && { reportedTotal: unary.reportedTotal }),
        };
        if (estimate && captured && stats.chunks > 0) {
          estimatedUsage = await resolveConversationUsage(context, evidence, stats, true);
          usage = estimatedUsage?.usage ?? null;
        } else if (shadow) {
          estimateStreamTokens(context, stats, evidence, true);
        }
      }
    } catch (error) {
      if (
        error instanceof ModelError &&
        (error.code === "usage_alias_conflict" || error.code === "invalid_upstream_usage")
      ) {
        telemetry.observeAttempt({
          billing_usage: { status: error.code === "usage_alias_conflict" ? "conflict" : "invalid" },
        });
        telemetry.observeGatewayError(error.code, error.message, "usage");
        await accounting.finalizeHold("unknown");
      }
      throw error;
    }
    const pendingUsage =
      !usage &&
      canDeliverPending(context, rawUsage) &&
      optionalChatUsage(clientJson, rawUsage) &&
      wasmBody === undefined;
    if (pendingUsage) usage = rawUsage ?? {};
    if (!usage) {
      telemetry.observeAttempt({
        billing_usage: {
          status: rawUsage ? "incomplete" : "missing",
          ...(rawUsage && { missing_dimensions: pricing.missingUsageDimensions(rawUsage) }),
        },
      });
      telemetry.observeGatewayError(
        "invalid_upstream_usage",
        rawUsage
          ? "Upstream usage is missing required billing evidence"
          : "Upstream omitted usage metadata",
        "usage",
      );
      await accounting.finalizeHold("unknown");
      channel.fail("retryable", undefined, latencyMs);
      throw new GatewayError(502, "invalid_upstream_usage", "Upstream omitted usage metadata");
    }
    if (estimatedUsage && prepared.upstreamProtocol !== operation && wasmBody === undefined) {
      clientJson = unary.render(operation, model.name, usage).body;
      responseModified = true;
    }
    telemetry.noteRoutingOutcome("complete");
    if (!pendingUsage)
      telemetry.observeAttempt({
        billing_usage: {
          status: "complete",
          source: estimatedUsage?.estimated ? "estimated" : "observed",
          ...(estimatedUsage?.estimatedDimensions && {
            estimated_dimensions: estimatedUsage.estimatedDimensions,
          }),
        },
      });

    let block:
      | (ReturnType<typeof classifyPluginBlock> & {
          rule: string;
          chargePolicy: "CHARGE_CUSTOMER" | "PLATFORM_ABSORB";
        })
      | undefined;
    const requestAudit = estimatedUsage?.audit
      ? [...preRequestAudit, estimatedUsage.audit]
      : preRequestAudit;
    let allAudit = requestAudit;
    const beforeReview = clientJson;

    if (
      !binaryResponse &&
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
      const audit = [...requestAudit, ...postRes.audit];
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
    if (pendingUsage && !block) {
      headers["x-gateway-billing-status"] = "pending";
      headers["x-should-retry"] = "false";
    }
    if (pendingUsage && block) await accounting.finalizeHold("unknown");
    const commitRes =
      pendingUsage && block
        ? undefined
        : await settle({
            terminalDelivery: true,
            pendingUsage,
            noBusinessOutput: binaryResponse
              ? false
              : (imageResponse && !imageCount) ||
                !hasProviderResult(operation, clientJson) ||
                (isReviewedOperation(operation) &&
                  (!hasGeneratedResponseOutput(
                    clientJson,
                    operation,
                    prepared.mergedOverrides.chatReasoningPath,
                  ) ||
                    (beforeReview !== clientJson &&
                      !hasGeneratedResponseOutput(
                        beforeReview,
                        operation,
                        prepared.mergedOverrides.chatReasoningPath,
                      )))),
            usage,
            plugin_audit: allAudit,
            charge_policy: block?.chargePolicy ?? "CHARGE_CUSTOMER",
            moderation_blocked: block !== undefined,
            allowAfterClientAbort: allowClientAbortGrace,
            ...(upstreamTaskId
              ? {
                  async_task: {
                    upstream_task_id: upstreamTaskId,
                    provider_plugin_id: provider.plugin_id,
                    result_json: clientJson,
                  },
                }
              : {}),
          });
    if (estimatedUsage?.estimated) telemetry.noteEstimatedUsage();
    if (commitRes && block && !block.isContentDecision) {
      deps.metrics.recordPlatformAbsorb(billingAccount.id, commitRes.supplier_cost_atoms);
    }

    if (upstreamTaskId) {
      const taskId = commitRes?.async_task_id;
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
    if (includeUsageCost && !block && !binaryResponse && costDecimal !== undefined) {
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
    const cacheWriteTokens =
      usage.cache_write_tokens !== undefined
        ? Number(usage.cache_write_tokens)
        : Number(usage.cache_write_5m_tokens ?? 0) + Number(usage.cache_write_1h_tokens ?? 0);
    deps.healthCollector?.recordAttemptOutcome({
      channelId: cand.channel.id,
      model: model.name,
      success: true,
      failoverIn: context.isFailover,
      ttftMs: latencyMs,
      generationMs: latencyMs,
      outputTokens: outTokens,
      inputTokens: Number(usage.input_tokens ?? 0),
      cachedInputTokens: Number(usage.cached_input_tokens ?? 0),
      cacheWriteTokens,
    });
    context.request.state?.adaptiveRouting?.observeChannel(cand.channel.id, true);

    pluginSignal.throwIfAborted();
    channel.succeed(latencyMs);
    if (c.req.raw.signal.aborted) return respondClientAborted(telemetry);
    if (block) {
      telemetry.noteClientTerminalError(block.code);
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
    if (binaryResponse) assertDeliveryAllowed();
    telemetry.emitAccessLog(200, null);
    if (binaryResponse) {
      headers["content-type"] = binaryResponse.contentType;
      return new Response(binaryResponse.bytes as BodyInit, { status: 200, headers });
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

  async function rejectUnclassifiedProviderFailure(body: Record<string, unknown>): Promise<never> {
    const error = upstreamRejection("retryable");
    telemetry.recordAttemptFailure(error.code, "protocol", describeFailure?.(body));
    await accounting.finalizeHold("unknown");
    throw error;
  }

  async function handleLogicalError(
    logical: MatchedProviderError,
    body: Record<string, unknown>,
  ): Promise<Response | RetryAttempt> {
    const { retry_kind, retry_after_ms, execution } = logical;
    observeResponse(body, undefined, logical);
    if (operation === "videos" && execution === "NOT_EXECUTED") {
      resources.setVideoAdmissionRetained(false);
    }
    const rejection = upstreamRejection(retry_kind);
    telemetry.recordAttemptFailure(rejection.code, retry_kind, describeFailure?.(body));
    const failureKind = await observeLogicalRejection(context, logical, rejection.code);
    const outcome = rejectedOutcome(execution === "NOT_EXECUTED");
    if (retry_kind === "client_error") {
      channel.release();
      releaseBackups();
      await accounting.finishFailedRequest();
      if (c.req.raw.signal.aborted) return respondClientAborted(telemetry);
      telemetry.emitAccessLog(rejection.status, rejection.code);
      return c.json(
        formatProtocolError(
          operation,
          rejection.status,
          rejection.code,
          rejection.message,
          requestId,
        ),
        rejection.status,
        responseHeaders(requestId, trace),
      );
    }

    return { outcome, error: rejection, failureKind, retryAfterMs: retry_after_ms };
  }
}
