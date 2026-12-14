import { GatewayError } from "@gateway/contracts";
import {
  isConversationalOperation,
  isImageOperation,
  object,
  optionalObject,
  type Operation,
} from "@gateway/ai/values";
import {
  copyExact,
  estimateRequestTokens,
  numberLiteral,
  parseClientJson,
  requestCharacters,
  inspectMeteredRequestSignals,
  isMultipartOperation,
  observedOutputLimit,
  resolveOutputReservationBounds,
  validateMeteredRequest,
  type UpstreamSemanticErrorKind,
} from "@gateway/ai";
import { DEFAULT_INFERENCE_TIMEOUT_MS, DEFAULT_OMITTED_MAX_OUTPUT_TOKENS } from "../config.ts";
import { declaredRequestSize } from "../public-ingress.ts";
import { ProxyRuntimeState } from "../proxy-state.ts";
import type { TraceContext } from "../observability.ts";
import { snapshotSupportsHostedTools, snapshotSupportsServiceTier } from "../pricing.ts";
import type {
  InferenceContext,
  InferenceFastHandoff,
  ProxyDependencies,
  InferenceRequest,
} from "./types.ts";
import { authenticateRequest, billingAccountQuotaScope, currentSnapshot } from "./auth.ts";
import { readRequestBytesBounded, utf8FatalDecoder } from "./body.ts";
import { summarizeClientParameters } from "./client-parameters.ts";
import { parseMultipartFormData } from "./multipart.ts";
import type { InferenceTelemetry } from "./telemetry.ts";
import type { InferenceResources } from "./resources.ts";
import { resolveInferenceRoutingPolicy } from "./routing-policy.ts";
import { eligibleIngressCandidates } from "./candidates.ts";
import { usesSharedMessageConversion } from "./provider-binding.ts";
import {
  applyMiddleOutTransform,
  bodyForModel,
  extractFallbackModels,
  extractRequestTags,
  extractSemanticFallbackModels,
  extractStickyAffinityContext,
  mergeAccountRoutingPreferences,
  parseOpenRouterModelSuffix,
  parseProviderPreferences,
  preferencesForModel,
  parseUsageIncludeFlag,
  stripRoutingExtensionFields,
} from "./routing-extensions.ts";

function validateImageRequestCount(
  body: Record<string, unknown>,
  operation: Operation,
  isMultipartOp: boolean,
  multipartEntries?: readonly [string, string | File][],
): void {
  if (!isImageOperation(operation)) return;
  if (isMultipartOp && multipartEntries) {
    let nCount = 0;
    for (const [key] of multipartEntries) {
      if (key === "n") nCount++;
    }
    if (nCount > 1) {
      throw new GatewayError(400, "invalid_request", "Multiple n fields specified");
    }
  }
  if (body.n === undefined || (!isMultipartOp && body.n === null)) return;
  if (isMultipartOp && typeof body.n === "string") {
    const trimmed = body.n.trim();
    if (/^[1-9]\d*$/.test(trimmed)) {
      const parsed = Number(trimmed);
      if (Number.isSafeInteger(parsed) && parsed > 0) return;
    }
    throw new GatewayError(400, "invalid_request", "n must be a positive integer");
  }
  if (
    typeof body.n !== "number" ||
    !Number.isSafeInteger(body.n) ||
    body.n <= 0 ||
    numberLiteral(body, "n") !== undefined
  ) {
    throw new GatewayError(400, "invalid_request", "n must be a positive integer");
  }
}

function validateInferenceMetering(
  body: Record<string, unknown>,
  operation: Operation,
  snap: InferenceRequest["snap"],
  modelName: string,
  isStream: boolean,
): void {
  const signals = inspectMeteredRequestSignals(body, operation);
  validateMeteredRequest(body, operation, {
    allowPricedAttributes: true,
    allowPricedServiceTier:
      !!signals.serviceTier && snapshotSupportsServiceTier(snap, signals.serviceTier),
    allowPricedHostedTools:
      signals.hostedTools.size > 0 &&
      snapshotSupportsHostedTools(snap, modelName, operation, signals.hostedTools, isStream),
  });
}

export type AdmittedInferencePlan = {
  primary: InferenceRequest;
  genericFallbacks: InferenceRequest[];
  contextWindowFallbacks: InferenceRequest[];
  contentPolicyFallbacks: InferenceRequest[];
};

function buildFallbackRequests(
  request: InferenceRequest,
  names: readonly string[] | undefined,
  fallbackReason?: UpstreamSemanticErrorKind,
): InferenceRequest[] {
  if (!names?.length) return [];
  const { snap, operation, billingAccount, explicitProviderPrefs } = request;
  const seen = new Set([request.model.name]);
  const baseBody = request.identityBody
    ? stripRoutingExtensionFields(applyMiddleOutTransform(operation, request.identityBody))
    : request.clientBody;
  const out: InferenceRequest[] = [];
  for (const name of names) {
    const parsed = parseOpenRouterModelSuffix(name, snap);
    if (seen.has(parsed.modelName)) continue;
    seen.add(parsed.modelName);
    const model = snap.models.get(parsed.modelName);
    if (!model?.enabled || !model.operations.includes(operation)) continue;
    if (request.key.models.length > 0 && !request.key.models.includes(model.name)) continue;
    const clientBody = bodyForModel(baseBody, operation, parsed);
    out.push({
      ...request,
      model,
      clientBody,
      ...resolveOutputReservationBounds(
        clientBody,
        operation,
        model.max_output_tokens,
        request.deps.config.defaultOmittedMaxOutputTokens ?? DEFAULT_OMITTED_MAX_OUTPUT_TOKENS,
      ),
      routing: resolveInferenceRoutingPolicy(model, operation),
      providerPrefs: mergeAccountRoutingPreferences(
        preferencesForModel(explicitProviderPrefs, parsed, request.identityBody ?? baseBody),
        billingAccount.routing_preferences,
      ),
      ...(() => {
        const stickyAffinity = extractStickyAffinityContext(
          billingAccount.id,
          model.name,
          operation,
          baseBody,
          request.c.req.raw.headers,
          request.initialChars,
        );
        return stickyAffinity ? { stickyKey: stickyAffinity.key, stickyAffinity } : {};
      })(),
      hasContextWindowFallback: undefined,
      hasContentPolicyFallback: undefined,
      ...(fallbackReason ? { fallbackReason } : {}),
      routedFromFallback: true,
    });
  }
  return out;
}

export async function admitInferenceRequest(
  c: InferenceContext,
  deps: ProxyDependencies,
  state: ProxyRuntimeState,
  operation: Operation,
  requestId: string,
  trace: TraceContext,
  requestStart: number,
  resources: InferenceResources,
  telemetry: InferenceTelemetry,
  pathOverride?: { model: string; stream: boolean },
  peerAddress?: string | (() => string | undefined),
  handoff?: InferenceFastHandoff,
): Promise<AdmittedInferencePlan> {
  const deferredIngress = handoff?.deferredIngress;
  let ingressChecked = !deferredIngress;
  try {
    resources.enter();
    const reqHeaders = c.req.raw.headers;
    let snap: InferenceRequest["snap"];
    let key: InferenceRequest["key"];
    let billingAccount: InferenceRequest["billingAccount"];
    if (handoff?.preAuth) {
      snap = handoff.preAuth.snap;
      key = handoff.preAuth.key;
      billingAccount = handoff.preAuth.billingAccount;
    } else {
      snap = currentSnapshot(deps.snapshot);
      const auth = authenticateRequest(c, snap, deps.config, operation, peerAddress, state);
      key = auth.key;
      billingAccount = auth.billingAccount;
      const check = deps.checkConsoleAdmission(billingAccount, key);
      if (check) await check;
    }
    telemetry.setRequestIdentity(key);

    const localAccountRelease = state.tryEnterBillingAccount(
      billingAccount.id,
      billingAccount.concurrency,
    );
    if (!localAccountRelease) {
      throw new GatewayError(429, "rate_limit_concurrency", "Billing account rate limit exceeded");
    }
    resources.setLocalAccount(localAccountRelease);

    const contentType = reqHeaders.get("content-type") ?? "";
    const isMultipartOp =
      isMultipartOperation(operation) && contentType.toLowerCase().includes("multipart/form-data");

    const bodyReadTimeoutMs =
      deps.config.bodyReadTimeoutMs ?? Math.min(deps.config.attemptTimeoutMs, 15_000);
    let bodyReadLimit = deps.config.maxBodyBytes;
    let declaredSize: number | null | undefined =
      handoff && "declaredSize" in handoff ? (handoff.declaredSize ?? null) : undefined;
    if (deps.bodyBufferBudget) {
      const parsed =
        declaredSize !== undefined
          ? (declaredSize ?? undefined)
          : declaredRequestSize(c.req.raw, bodyReadLimit);
      declaredSize = parsed ?? null;
      bodyReadLimit = parsed ?? bodyReadLimit;
      resources.setBodyBuffer(deps.bodyBufferBudget.reserve(bodyReadLimit));
    }
    let clientBody: Record<string, unknown>;
    let multipartEntries: [string, string | File][] | undefined;

    if (isMultipartOp) {
      const received = await readRequestBytesBounded(
        c.req.raw,
        bodyReadLimit,
        bodyReadTimeoutMs,
        state.deadlines,
        resources.isDraining,
        resources.setAbortNotify,
        declaredSize,
      );
      const entries = parseMultipartFormData(received, contentType);
      const meta: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
      for (const [key, value] of entries) {
        if ((key === "prompt" || key === "input" || key === "stream") && Object.hasOwn(meta, key)) {
          throw new GatewayError(400, "invalid_request", `Multipart ${key} must appear once`);
        }
        meta[key] =
          typeof value === "string"
            ? value
            : { filename: value.name, size: value.size, type: value.type };
      }
      multipartEntries = entries;
      if (
        meta.stream !== undefined &&
        meta.stream !== "true" &&
        meta.stream !== "false" &&
        meta.stream !== true &&
        meta.stream !== false
      ) {
        throw new GatewayError(400, "invalid_request", "stream must be a boolean");
      }
      clientBody = {
        ...meta,
        stream: meta.stream === "true" || meta.stream === true,
      };
    } else {
      const rawBytes = await readRequestBytesBounded(
        c.req.raw,
        bodyReadLimit,
        bodyReadTimeoutMs,
        state.deadlines,
        resources.isDraining,
        resources.setAbortNotify,
        declaredSize,
      );
      let text: string;
      try {
        text = utf8FatalDecoder.decode(rawBytes);
      } catch {
        throw new GatewayError(400, "invalid_request", "Request body must be valid UTF-8");
      }
      const parsedRaw = object(parseClientJson(text));
      if (telemetry.publicLog || deps.recordInferenceRequest)
        telemetry.clientParameters = summarizeClientParameters(operation, parsedRaw);
      clientBody = pathOverride
        ? copyExact(parsedRaw, {
            ...parsedRaw,
            model: pathOverride.model,
            stream: pathOverride.stream,
          })
        : parsedRaw;
    }

    telemetry.setRequestedOutputLimit(observedOutputLimit(clientBody, operation));
    let selectedInputModel = typeof clientBody.model === "string" ? clientBody.model.trim() : "";
    let rawModelName = selectedInputModel;
    if (!rawModelName && (operation === "files" || operation === "batches")) {
      const headerModel = reqHeaders.get("x-gateway-model")?.trim();
      if (headerModel) {
        selectedInputModel = headerModel;
        rawModelName = headerModel;
      } else {
        for (const candidateModel of snap.models.values()) {
          if (
            candidateModel.enabled &&
            candidateModel.operations.includes(operation) &&
            (key.models.length === 0 || key.models.includes(candidateModel.name))
          ) {
            rawModelName = candidateModel.name;
            break;
          }
        }
      }
    }
    const explicitProviderPrefs = isMultipartOp ? undefined : parseProviderPreferences(clientBody);
    const rawFallbackModels = isMultipartOp
      ? []
      : extractFallbackModels(
          clientBody,
          rawModelName,
          rawModelName ? billingAccount.routing_preferences?.fallback_models : undefined,
        );
    const orderedRawCandidates: string[] = [];
    const seenRaw = new Set<string>();
    for (const candidate of [...(rawModelName ? [rawModelName] : []), ...rawFallbackModels]) {
      const trimmed = candidate.trim();
      if (trimmed && !seenRaw.has(trimmed)) {
        seenRaw.add(trimmed);
        orderedRawCandidates.push(trimmed);
      }
    }
    if (orderedRawCandidates.length === 0) {
      throw new GatewayError(400, "invalid_request", "Missing model");
    }
    let parsedModel: ReturnType<typeof parseOpenRouterModelSuffix> | undefined;
    let model: ReturnType<typeof snap.models.get>;
    let chosenIndex = -1;
    let firstForbidden = false;
    for (let i = 0; i < orderedRawCandidates.length; i++) {
      const parsed = parseOpenRouterModelSuffix(orderedRawCandidates[i]!, snap);
      if (key.models.length > 0 && !key.models.includes(parsed.modelName)) {
        if (i === 0) firstForbidden = true;
        continue;
      }
      const candidateModel = snap.models.get(parsed.modelName);
      if (
        !candidateModel ||
        !candidateModel.enabled ||
        !candidateModel.operations.includes(operation)
      ) {
        continue;
      }
      parsedModel = parsed;
      model = candidateModel;
      chosenIndex = i;
      break;
    }
    if (!model || !parsedModel) {
      if (firstForbidden) {
        throw new GatewayError(403, "model_not_allowed", "API key cannot access this model");
      }
      throw new GatewayError(404, "model_not_found", "Model or operation is unavailable");
    }
    const modelName = parsedModel.modelName;
    const requestProviderPrefs = preferencesForModel(
      explicitProviderPrefs,
      parsedModel,
      clientBody,
    );
    const providerPrefs = mergeAccountRoutingPreferences(
      requestProviderPrefs,
      billingAccount.routing_preferences,
    );
    const remainingFallbacks = orderedRawCandidates.slice(chosenIndex + 1);
    const fallbackModels = isMultipartOp
      ? []
      : extractFallbackModels(
          remainingFallbacks.length > 0 ? { models: remainingFallbacks } : {},
          model.name,
          billingAccount.routing_preferences?.fallback_models,
        );
    const routedFromFallback = chosenIndex > 0;
    const includeUsageCost = isMultipartOp ? false : parseUsageIncludeFlag(clientBody);
    const appReferer =
      reqHeaders.get("http-referer")?.trim() || reqHeaders.get("referer")?.trim() || undefined;
    const appTitle = reqHeaders.get("x-title")?.trim() || undefined;
    const requestTags = extractRequestTags(clientBody, reqHeaders, key.tags);
    telemetry.setAttribution({ appReferer, appTitle, tags: requestTags });
    const rawStickyBody = clientBody;
    let identityBody: Record<string, unknown> | undefined;
    if (!isMultipartOp) {
      const transformed = applyMiddleOutTransform(operation, clientBody);
      const cleaned = stripRoutingExtensionFields(transformed);
      if (cleaned !== clientBody || modelName !== rawModelName || parsedModel.enableThinking) {
        identityBody = clientBody;
        clientBody = bodyForModel(cleaned, operation, parsedModel);
      }
    }
    telemetry.setModel(model.name);

    const isStream =
      clientBody.stream === true || (operation === "speech" && clientBody.stream_format === "sse");
    validateInferenceMetering(clientBody, operation, snap, model.name, isStream);
    validateImageRequestCount(clientBody, operation, isMultipartOp, multipartEntries);

    if (operation === "videos" && isStream) {
      throw new GatewayError(
        400,
        "invalid_request",
        "Video task creation does not support streaming",
      );
    }
    const routing = resolveInferenceRoutingPolicy(model, operation);
    telemetry.beginResponseTracking(isStream, routing.ordering?.first_content_target_ms);
    const output = resolveOutputReservationBounds(
      clientBody,
      operation,
      model.max_output_tokens,
      deps.config.defaultOmittedMaxOutputTokens ?? DEFAULT_OMITTED_MAX_OUTPUT_TOKENS,
    );

    const initialChars = isMultipartOp ? undefined : requestCharacters(operation, clientBody);
    const stickyAffinity = extractStickyAffinityContext(
      billingAccount.id,
      model.name,
      operation,
      rawStickyBody,
      c.req.raw.headers,
      initialChars,
    );
    const stickyKey = stickyAffinity?.key;
    const maxStreamDurationMs = deps.config.streamMaxDurationMs ?? DEFAULT_INFERENCE_TIMEOUT_MS;
    const firstByteDeadlineMs =
      deps.config.firstByteTimeoutMs !== undefined
        ? requestStart + deps.config.firstByteTimeoutMs
        : null;
    const request: InferenceRequest = {
      c,
      deps,
      state,
      operation,
      requestId,
      trace,
      requestStart,
      snap,
      key,
      billingAccount,
      model,
      clientBody,
      multipartEntries,
      isMultipartOp,
      isStream,
      includeChatUsage:
        operation === "chat" && optionalObject(clientBody.stream_options).include_usage === true,
      ...output,
      initialChars,
      routing,
      maxStreamDurationMs,
      firstByteDeadlineMs,
      ...(providerPrefs ? { providerPrefs } : {}),
      ...(explicitProviderPrefs ? { explicitProviderPrefs } : {}),
      ...(stickyKey ? { stickyKey } : {}),
      ...(stickyAffinity ? { stickyAffinity } : {}),
      ...(fallbackModels.length > 0 ? { fallbackModels } : {}),
      ...(routedFromFallback ? { routedFromFallback: true } : {}),
      ...(includeUsageCost ? { includeUsageCost: true } : {}),
      ...(identityBody ? { identityBody, identityModel: selectedInputModel || null } : {}),
      ...(appReferer ? { appReferer } : {}),
      ...(appTitle ? { appTitle } : {}),
      ...(requestTags.length > 0 ? { requestTags } : {}),
    };
    const genericFallbacks = buildFallbackRequests(request, request.fallbackModels);
    const adaptiveConfig =
      model.adaptive_routing && typeof model.adaptive_routing === "object"
        ? model.adaptive_routing
        : undefined;
    const contextWindowFallbackNames = isMultipartOp
      ? []
      : extractSemanticFallbackModels(
          "context_window_fallbacks",
          rawStickyBody,
          model.name,
          adaptiveConfig?.context_window_fallbacks,
          billingAccount.routing_preferences?.context_window_fallbacks,
        );
    const contentPolicyFallbackNames = isMultipartOp
      ? []
      : extractSemanticFallbackModels(
          "content_policy_fallbacks",
          rawStickyBody,
          model.name,
          adaptiveConfig?.content_policy_fallbacks,
          billingAccount.routing_preferences?.content_policy_fallbacks,
        );
    const contextWindowFallbacks = buildFallbackRequests(
      request,
      contextWindowFallbackNames,
      "context_window_exceeded",
    );
    const contentPolicyFallbacks = buildFallbackRequests(
      request,
      contentPolicyFallbackNames,
      "content_policy_violation",
    );
    const plan: AdmittedInferencePlan = {
      primary: request,
      genericFallbacks,
      contextWindowFallbacks,
      contentPolicyFallbacks,
    };
    const allCandidates = [
      request,
      ...genericFallbacks,
      ...contextWindowFallbacks,
      ...contentPolicyFallbacks,
    ];
    const eligibleModels = allCandidates.map((candidate) => ({
      candidate,
      routes: eligibleIngressCandidates(candidate),
    }));
    const routedBounds = eligibleModels.flatMap(({ candidate, routes }) =>
      routes.length > 0 ? [candidate.outputBound] : [],
    );
    const maxOutputBound = routedBounds.length ? Math.max(...routedBounds) : output.outputBound;
    const omitMessageExtensions =
      isConversationalOperation(operation) &&
      eligibleModels.every(({ candidate, routes }) =>
        routes.every(({ channel, route }) =>
          usesSharedMessageConversion(snap, channel, route, operation, candidate.isStream),
        ),
      );
    const estimatedInput = isConversationalOperation(operation)
      ? estimateRequestTokens(operation, clientBody, omitMessageExtensions)
      : Math.ceil((initialChars ?? 200) / 4);
    const estimatedTokens = Math.min(
      Number.MAX_SAFE_INTEGER,
      Math.max(1, estimatedInput + maxOutputBound),
    );
    let projAcq: Awaited<ReturnType<typeof deps.cluster.acquireRateLimit>>;
    if (deferredIngress) {
      ingressChecked = true;
      deferredIngress.beginWait();
      try {
        projAcq = await deps.cluster.acquireRateLimit(
          billingAccountQuotaScope(billingAccount.id),
          {
            rpm: billingAccount.rpm,
            tpm: billingAccount.tpm,
            concurrency: billingAccount.concurrency,
          },
          estimatedTokens,
          deps.config.holdTtlMs,
          resources.revokeAccountPermit,
          deferredIngress.spec,
        );
      } finally {
        deferredIngress.endWait();
      }
      if (c.req.raw.signal.aborted) {
        if (projAcq.ok) {
          projAcq.release?.();
          if (projAcq.settleTokens) resources.addQuotaSettlement(projAcq.settleTokens);
        }
        throw new GatewayError(499, "client_aborted", "Client disconnected");
      }
    } else {
      projAcq = await deps.cluster.acquireRateLimit(
        billingAccountQuotaScope(billingAccount.id),
        {
          rpm: billingAccount.rpm,
          tpm: billingAccount.tpm,
          concurrency: billingAccount.concurrency,
        },
        estimatedTokens,
        deps.config.holdTtlMs,
        resources.revokeAccountPermit,
      );
    }
    if (!projAcq.ok) {
      if (projAcq.reason === "ip_rate_limited" && deferredIngress) {
        throw deferredIngress.denyError("ip_rate_limited", projAcq.retryAfterMs);
      }
      if (projAcq.reason === "ingress_quota_unavailable" && deferredIngress) {
        throw deferredIngress.denyError("ingress_quota_unavailable");
      }
      if (projAcq.reason === "unavailable" || projAcq.reason === "ingress_quota_unavailable") {
        throw new GatewayError(
          503,
          "rate_limit_unavailable",
          "Shared request quota is unavailable",
        );
      }
      throw new GatewayError(
        429,
        `rate_limit_${projAcq.reason}`,
        "Billing account rate limit exceeded",
      );
    }
    if (projAcq.release) resources.setAccountLimit(projAcq.release);
    if (projAcq.settleTokens) resources.addQuotaSettlement(projAcq.settleTokens);
    if ((key.rpm && key.rpm > 0) || (key.tpm && key.tpm > 0)) {
      const keyAcq = await deps.cluster.acquireRateLimit(
        `api_key:${key.id}`,
        {
          rpm: key.rpm && key.rpm > 0 ? key.rpm : billingAccount.rpm,
          tpm: key.tpm && key.tpm > 0 ? key.tpm : billingAccount.tpm,
          concurrency: billingAccount.concurrency,
        },
        estimatedTokens,
        deps.config.holdTtlMs,
        resources.revokeAccountPermit,
      );
      if (!keyAcq.ok) {
        throw new GatewayError(
          429,
          `key_rate_limit_${keyAcq.reason}`,
          "API key rate limit exceeded",
        );
      }
      if (keyAcq.release) {
        const prev = projAcq.release;
        const keyRelease = keyAcq.release;
        resources.setAccountLimit(() => {
          keyRelease();
          prev?.();
        });
      }
      if (keyAcq.settleTokens) resources.addQuotaSettlement(keyAcq.settleTokens);
    }
    const asyncTasks = deps.asyncTasks;
    if (operation === "videos" && asyncTasks) {
      const limit = Math.min(
        billingAccount.concurrency,
        deps.config.maxActiveAsyncTasksPerBillingAccount ?? 10,
      );
      const submitBudgetMs =
        deps.config.firstByteTimeoutMs ??
        Math.max(deps.config.holdTtlMs, deps.config.attemptTimeoutMs, 300_000) * 10;
      const leaseMs = Math.max(2 * 3_600_000, submitBudgetMs + 120_000);
      const admitted = await asyncTasks.reserveTaskSlot({
        requestId,
        billingAccountId: billingAccount.id,
        limit,
        cancelCooldownMs: deps.config.asyncTaskCancelCooldownMs ?? 0,
        leaseMs,
      });
      if (!admitted) {
        throw new GatewayError(
          429,
          "rate_limit_async_tasks",
          "Too many concurrent active async video tasks for this billingAccount",
        );
      }
      resources.setVideoAdmission(() => asyncTasks.releaseTaskSlot(requestId, billingAccount.id));
    }
    return plan;
  } catch (err) {
    if (deferredIngress && !ingressChecked) {
      ingressChecked = true;
      await deferredIngress.flushEarly();
    }
    throw err;
  }
}
