import { logErrorCode, type PublicRequestLog } from "../inference-request-log.ts";
import { safeProviderIdentifier } from "@gateway/ai";
import { isConversationalOperation, type Operation, type Protocol } from "@gateway/ai/values";
import {
  generationResponseIdDigest,
  type ApiKeyRecord,
  type InferenceAttemptDiagnostic,
  type InferenceAttemptWrite,
  type InferenceRequestDiagnostic,
  type ReconciliationReason,
  type ReservationPolicyDiagnostic,
} from "@gateway/ledger";
import type { RequestFailureKind } from "@gateway/kernel";
import { fastUuid } from "../proxy-state.ts";
import type { AccessLogRecord, TraceContext } from "../observability.ts";
import type { UpstreamTimingObserver } from "@gateway/contracts";
import { routingLatencySample } from "../adaptive-routing-stats.ts";
import type { adaptiveOrdering } from "./adaptive-routing.ts";
import { createRequestTrace, createTransportTiming } from "../first-text-trace.ts";
import {
  channelFailureKind,
  preparedOutputLimitSource,
  type ChannelFailureKind,
  type ChannelFailureStage,
  type RoutingDispatch,
  type RoutingOutcome,
} from "./attempt/observation.ts";
import type { TraceAttempt } from "../trace-types.ts";
import { classifyRequestFailureKind } from "./attempt/response/http.ts";
import type { ProxyDependencies } from "./types.ts";

type InferenceTelemetryDependencies = Pick<
  ProxyDependencies,
  "config" | "metrics" | "recordInferenceRequest" | "traceQueue"
>;

export class InferenceTelemetry {
  private readonly attempts = new Map<string, InferenceAttemptDiagnostic>();
  private readonly reservationPolicies = new Map<string, ReservationPolicyDiagnostic>();
  private activeAttemptId: string | undefined;
  private preparedOutputLimit: string | undefined;
  private readonly snapshots = new WeakMap<InferenceAttemptDiagnostic, InferenceAttemptWrite>();
  private attemptWriteVersion = 0;
  businessOutput = false;
  private clientSse: "buffered" | "relayed" | undefined;
  private clientTerminalError: string | undefined;
  private requestedOutputLimit: string | undefined;
  private logBillingRequestId: string | null = null;
  clientParameters: InferenceRequestDiagnostic["client_parameters"];
  budgetRejection: InferenceRequestDiagnostic["budget_rejection"];
  private videoTask: InferenceRequestDiagnostic["video_task"];
  private logBillingAccountId: string | null = null;
  private logApiKeyId: string | null = null;
  private logEnterpriseMemberId: string | null = null;
  private logModel: string | null = null;
  private logStream = false;
  private logChannel: string | null = null;
  private logChannelId: string | null = null;
  private logFailureKind: RequestFailureKind | null = null;
  private logAttempts = 0;
  private logFailover = false;
  private logModBlocked = false;
  private logTokenizer: AccessLogRecord["tokenizer"];
  private logUsageSource: "estimated" | "observed_partial" | undefined;
  private logTtftMs: number | null = null;
  private healthAttemptStart = 0;
  firstContentMs: number | undefined;
  private logResponseId: string | null = null;
  private logResponseIdDigest: string | undefined;
  private logAppReferer: string | null = null;
  private logAppTitle: string | null = null;
  private logTags: string[] = [];
  requestTrace: ReturnType<typeof createRequestTrace> | undefined;
  private traceProtocol: Protocol | null = null;
  private traceChannel: string | undefined;
  private failureRecorded = false;
  private channelStage: ChannelFailureStage = "request_prepare";
  private waitingForFirstText = false;
  private logged = false;
  private awaitingBridgeResponse = false;
  private routingModel: string | undefined;
  private routingTargetMs: number | undefined;
  adaptiveFeedback: NonNullable<ReturnType<typeof adaptiveOrdering>>["feedback"] | undefined;
  private routingAttempt:
    | {
        routeId: string;
        dispatch: RoutingDispatch;
        outcome?: RoutingOutcome;
        writtenAt?: number;
        headersAt?: number;
        firstContent?: boolean;
        processingMs?: number;
        onTime?: boolean;
        outputTokens?: number;
      }
    | undefined;

  constructor(
    private readonly deps: InferenceTelemetryDependencies,
    private readonly operation: Operation,
    private readonly requestId: string,
    private readonly trace: TraceContext,
    private readonly requestStart: number,
    readonly publicLog?: PublicRequestLog,
  ) {}

  get trackFirstText(): boolean {
    return this.traceProtocol !== null;
  }

  observeVideoTask(observation: NonNullable<InferenceRequestDiagnostic["video_task"]>): void {
    this.videoTask = observation;
  }

  setBillingRequestId(id: string): void {
    this.logBillingRequestId = id;
  }

  setRequestIdentity(
    key: Pick<ApiKeyRecord, "id" | "billing_account_id" | "enterprise_member_id">,
  ): void {
    this.logBillingAccountId = key.billing_account_id;
    this.logApiKeyId = key.id;
    this.logEnterpriseMemberId = key.enterprise_member_id ?? null;
  }

  setModel(model: string): void {
    this.logModel = model;
  }

  setResponseId(id: string | null): void {
    this.logResponseId = safeProviderIdentifier(id, 256) ?? null;
    this.logResponseIdDigest =
      id && id.length <= 200 && !this.logResponseId ? generationResponseIdDigest(id) : undefined;
  }

  setAttribution(meta: {
    appReferer?: string | undefined;
    appTitle?: string | undefined;
    tags?: readonly string[] | undefined;
  }): void {
    if (meta.appReferer !== undefined) this.logAppReferer = meta.appReferer.slice(0, 512);
    if (meta.appTitle !== undefined) this.logAppTitle = meta.appTitle.slice(0, 200);
    if (meta.tags !== undefined) this.logTags = [...meta.tags];
  }

  setChannel(channel: string, channelId?: string | null): void {
    this.logChannel = channel;
    this.logFailureKind = null;
    if (channelId !== undefined) this.logChannelId = channelId;
  }

  setFailureKind(kind: RequestFailureKind | null): void {
    this.logFailureKind = kind;
  }

  setStage(stage: ChannelFailureStage): void {
    this.channelStage = stage;
  }

  setRequestedOutputLimit(value: string | undefined): void {
    this.requestedOutputLimit = value;
  }

  setReservationPolicy(attemptId: string, policy: ReservationPolicyDiagnostic) {
    this.reservationPolicies.set(attemptId, policy);
  }

  observePreparedOutput(sent: string | undefined, reserved: number | undefined): void {
    this.preparedOutputLimit = sent;
    const requested = this.requestedOutputLimit;
    this.observeAttempt({
      ...(requested && { requested_output_tokens: requested }),
      ...(reserved !== undefined && { reserved_output_tokens: reserved }),
      ...(sent && {
        output_limit_source: preparedOutputLimitSource(sent, requested, reserved),
      }),
    });
  }

  observeAttempt(observation: Partial<InferenceAttemptDiagnostic>): void {
    const activeId = this.activeAttemptId;
    const current = activeId ? this.attempts.get(activeId) : undefined;
    if (!current) return;
    const {
      finish_reasons,
      adapted_finish_reasons,
      provider_error,
      response_body_limit,
      upstream_hosted_tool_calls,
      ...fields
    } = observation;
    const snapshotted = this.snapshots.has(current);
    const active = snapshotted ? { ...current } : current;
    if (snapshotted) this.attempts.set(activeId!, active);
    Object.assign(active, fields);
    if (upstream_hosted_tool_calls !== undefined)
      active.upstream_hosted_tool_calls = Math.max(
        active.upstream_hosted_tool_calls ?? 0,
        upstream_hosted_tool_calls,
      );
    if (provider_error) active.provider_error = { ...active.provider_error, ...provider_error };
    if (response_body_limit)
      active.response_body_limit = { ...active.response_body_limit, ...response_body_limit };
    for (const [key, reasons] of [
      ["finish_reasons", finish_reasons],
      ["adapted_finish_reasons", adapted_finish_reasons],
    ] as const) {
      if (!reasons) continue;
      const existing = active[key] ? [...active[key]] : [];
      for (const finish of reasons) {
        if (
          existing.length < 32 &&
          !existing.some((prior) => prior.index === finish.index && prior.reason === finish.reason)
        )
          existing.push(finish);
      }
      active[key] = existing;
    }
  }

  observeGatewayError(code: string, message?: string, stage: string = this.channelStage): void {
    this.observeAttempt({
      gateway_error: {
        code: logErrorCode(code) ?? "request_failed",
        stage,
        ...(message && { message }),
      },
    });
  }

  confirmUpstreamTerminal(event: string): void {
    const active = this.activeAttemptId ? this.attempts.get(this.activeAttemptId) : undefined;
    if (active)
      this.observeAttempt({
        terminal_event: active.terminal_event ?? event,
        upstream_protocol_complete: true,
      });
  }

  ensureGatewayError(code: string, message?: string): void {
    const active = this.activeAttemptId ? this.attempts.get(this.activeAttemptId) : undefined;
    if (!active?.gateway_error) this.observeGatewayError(code, message);
  }

  noteClientSse(kind: "buffered" | "relayed" | "bridge"): void {
    this.awaitingBridgeResponse = kind === "bridge";
    if (kind === "bridge") kind = "relayed";
    if (this.clientSse !== "relayed") this.clientSse = kind;
  }

  noteClientTerminalError(code: string): void {
    this.clientTerminalError = logErrorCode(code) ?? "request_failed";
  }

  reconciliationReason(): ReconciliationReason {
    const active = this.activeAttemptId ? this.attempts.get(this.activeAttemptId) : undefined;
    if (!active) return "upstream_outcome_unobserved";
    switch (active.billing_usage?.status) {
      case "missing":
        return "usage_missing";
      case "incomplete":
        return "usage_incomplete";
      case "invalid":
        return "usage_invalid";
      case "conflict":
        return "usage_conflict";
    }
    if (active.response_body_limit) return "response_body_limit";
    if (active.gateway_error?.code === "ledger_commit_failed") return "ledger_commit_unconfirmed";
    if (active.gateway_error?.code === "upstream_fee_unconfirmed")
      return "upstream_fee_unconfirmed";
    if (active.terminal_event || active.provider_error || (active.upstream_status ?? 0) >= 400)
      return "upstream_fee_unconfirmed";
    return "upstream_outcome_unobserved";
  }

  attemptDetails(id = this.activeAttemptId): Readonly<InferenceAttemptDiagnostic> | undefined {
    return id ? this.attempts.get(id) : undefined;
  }

  attemptSnapshot(attemptId = this.activeAttemptId): InferenceAttemptWrite | undefined {
    const details = attemptId && this.attempts.get(attemptId);
    if (!details || !attemptId) return undefined;
    const existing = this.snapshots.get(details);
    if (existing) return existing;
    const snapshot = {
      attempt_id: attemptId,
      request_id: this.requestId,
      write_version: ++this.attemptWriteVersion,
      details,
    };
    this.snapshots.set(details, snapshot);
    return snapshot;
  }

  setLatency(latency: number): void {
    this.logTtftMs = latency;
  }

  private readonly stopWaitingForFirstText = (): void => {
    if (!this.waitingForFirstText) return;
    this.waitingForFirstText = false;
    this.deps.metrics.waitingFirstText--;
  };

  beginResponseTracking(isStream: boolean, routingTargetMs?: number): void {
    this.logStream = isStream;
    this.setRoutingTarget(routingTargetMs);
    this.traceProtocol =
      isStream && isConversationalOperation(this.operation) ? this.operation : null;
    if (
      this.deps.traceQueue ||
      this.deps.recordInferenceRequest ||
      (this.traceProtocol &&
        (this.deps.config.traceMetrics || this.deps.metrics.isAccessLogEnabled))
    ) {
      this.requestTrace = createRequestTrace(
        this.requestStart,
        this.traceProtocol,
        Math.max(
          this.deps.config.traceExport?.maxAttempts ?? 0,
          this.deps.recordInferenceRequest ? 16 : 0,
        ),
        this.stopWaitingForFirstText,
      );
      if (this.traceProtocol && this.deps.config.traceMetrics) {
        this.waitingForFirstText = true;
        this.deps.metrics.waitingFirstText++;
      }
    }
  }

  private setRoutingTarget(routingTargetMs?: number): void {
    this.routingTargetMs = routingTargetMs;
    this.routingModel =
      isConversationalOperation(this.operation) &&
      this.logModel &&
      (routingTargetMs !== undefined ||
        this.deps.config.routingObservationModels?.has(this.logModel))
        ? this.logModel
        : undefined;
  }

  switchModel(model: string, routingTargetMs?: number): void {
    this.finishRoutingAttempt();
    this.logModel = model;
    this.setRoutingTarget(routingTargetMs);
    this.adaptiveFeedback = undefined;
  }

  nextAttemptNumber(): number {
    return this.logAttempts + 1;
  }

  beginAttempt(
    channel: string,
    routeId: string,
    id: string,
    number: number,
    startedAt: number,
    timing: ReturnType<typeof createTransportTiming> | undefined,
  ): void {
    if (this.routingModel) {
      this.finishRoutingAttempt();
      this.routingAttempt = { routeId, dispatch: "not_sent" };
    }
    this.logAttempts = number;
    this.healthAttemptStart = startedAt;
    this.firstContentMs = undefined;
    this.traceChannel = channel;
    this.failureRecorded = false;
    this.channelStage = "request_prepare";
    this.activeAttemptId = id;
    this.preparedOutputLimit = undefined;
    const policy = this.reservationPolicies.get(id);
    this.attempts.set(id, {
      order: this.attempts.get(id)?.order ?? this.attempts.size + 1,
      channel,
      ...(this.logChannelId && { channel_id: this.logChannelId }),
      route_id: routeId,
      dispatch: "not_sent",
      ...(policy && { reservation_policy: policy }),
    });
    this.requestTrace?.beginAttempt(startedAt, { id, number, channel }, timing);
  }

  get transportObserver(): UpstreamTimingObserver | undefined {
    const trace = this.requestTrace?.transportObserver;
    const routing = this.routingAttempt;
    if (!routing && !this.deps.recordInferenceRequest) return trace;
    const attemptId = this.activeAttemptId;
    return (phase, at) => {
      if (phase === "request_written") {
        if (this.activeAttemptId === attemptId) this.observeDispatch("sent");
        if (routing) {
          routing.dispatch = "sent";
          routing.writtenAt ??= at;
        }
      } else if (phase === "response_headers" && routing) {
        routing.headersAt ??= at;
      }
      trace?.(phase, at);
    };
  }

  private observeDispatch(dispatch: RoutingDispatch): void {
    this.observeAttempt({
      dispatch: dispatch === "possible" ? "uncertain" : dispatch,
      ...(dispatch === "sent" &&
        this.preparedOutputLimit && { sent_output_tokens: this.preparedOutputLimit }),
    });
  }

  noteRoutingDispatch(dispatch: RoutingDispatch): void {
    this.observeDispatch(dispatch);
    if (this.routingAttempt && this.routingAttempt.dispatch !== "sent")
      this.routingAttempt.dispatch = dispatch;
  }

  get waitingForRoutingContent(): boolean {
    return this.routingAttempt?.writtenAt !== undefined && !this.routingAttempt.firstContent;
  }

  observeRoutingContent(): void {
    const now = performance.now();
    this.firstContentMs ??= now - this.healthAttemptStart;
    const attempt = this.routingAttempt;
    if (!this.routingModel || attempt?.writtenAt === undefined || attempt.firstContent) return;
    attempt.firstContent = true;
    const elapsedMs = now - attempt.writtenAt;
    this.observeRoutingLatency(elapsedMs);
    this.deps.metrics.routing.observeFirstContent(
      this.routingModel,
      attempt.routeId,
      elapsedMs / 1000,
    );
  }

  get routingProcessingStart(): number | undefined {
    return this.adaptiveFeedback && this.waitingForRoutingContent ? performance.now() : undefined;
  }

  excludeRoutingProcessing(startedAt: number | undefined): void {
    if (startedAt !== undefined && this.routingAttempt)
      this.routingAttempt.processingMs =
        (this.routingAttempt.processingMs ?? 0) + (performance.now() - startedAt);
  }

  observeRoutingUnaryBody(): void {
    const attempt = this.routingAttempt;
    if (this.adaptiveFeedback && attempt?.writtenAt !== undefined)
      this.observeRoutingLatency(performance.now() - attempt.writtenAt);
  }

  private observeRoutingLatency(elapsedMs: number): void {
    const attempt = this.routingAttempt;
    const target = this.routingTargetMs;
    if (!attempt || target === undefined || attempt.writtenAt === undefined) return;
    const headersMs = (attempt.headersAt ?? attempt.writtenAt) - attempt.writtenAt;
    const onTime = routingLatencySample(elapsedMs, attempt.processingMs ?? 0, headersMs, target);
    if (onTime !== undefined) attempt.onTime = onTime;
  }

  observeRoutingSettledUsage(outputTokens: string | undefined): void {
    if (!this.adaptiveFeedback || !this.routingAttempt || outputTokens === undefined) return;
    const output = Number(outputTokens);
    if (Number.isSafeInteger(output) && output >= 0) this.routingAttempt.outputTokens = output;
  }

  noteRoutingOutcome(outcome: RoutingOutcome): void {
    if (this.routingAttempt) this.routingAttempt.outcome ??= outcome;
  }

  noteRoutingInvalidUsage(): void {
    if (this.routingAttempt) this.routingAttempt.outcome = "failed";
  }

  private finishRoutingAttempt(): void {
    const attempt = this.routingAttempt;
    if (!this.routingModel || !attempt) return;
    this.routingAttempt = undefined;
    if (
      attempt.dispatch !== "not_sent" &&
      (attempt.outcome === "complete" || attempt.outcome === "failed")
    ) {
      this.adaptiveFeedback?.(
        attempt.routeId,
        attempt.outcome === "complete",
        attempt.onTime,
        attempt.outputTokens,
      );
    }
    this.deps.metrics.routing.observeAttempt(
      this.routingModel,
      attempt.routeId,
      this.logStream ? "stream" : "unary",
      attempt.dispatch,
      attempt.outcome ?? "local",
    );
  }

  failover(): void {
    this.logFailover = true;
    this.deps.metrics.failoversTotal++;
  }

  moderationBlocked(): void {
    this.logModBlocked = true;
    this.deps.metrics.moderationBlocksTotal++;
  }

  noteTokenizer(result: NonNullable<typeof this.logTokenizer>): void {
    if (result.mode === "shadow") this.deps.metrics.observeTokenizerShadow(this.requestId, result);
    else this.logTokenizer = result;
  }

  noteEstimatedUsage(): void {
    this.logUsageSource = "estimated";
    this.deps.metrics.estimatedStreamSettlements++;
  }

  noteObservedPartialUsage(): void {
    this.logUsageSource = "observed_partial";
  }

  recordAttemptFailure(
    code: string,
    kind: ChannelFailureKind = channelFailureKind(code),
    details?: TraceAttempt["providerError"],
    stage = this.channelStage,
  ): void {
    const active = this.activeAttemptId ? this.attempts.get(this.activeAttemptId) : undefined;
    if (active && !active.gateway_error) this.observeGatewayError(code, undefined, stage);
    if (
      details &&
      active?.provider_error &&
      (!active.provider_error.code || details.code === active.provider_error.code)
    )
      this.observeAttempt({
        provider_error: { ...active.provider_error, summary: details.summary },
      });
    if (!this.traceChannel || this.failureRecorded) return;
    this.failureRecorded = true;
    if (this.routingAttempt && stage !== "request_prepare") {
      if (kind === "rate_limit") this.noteRoutingOutcome("rate_limited");
      else if (kind === "client_error") this.noteRoutingOutcome("rejected");
      else if (kind !== "capacity" && !/^provider_(?:plugin|capacity|adapter)/.test(code)) {
        this.noteRoutingOutcome("failed");
      }
    }
    this.deps.metrics.recordChannelFailure(this.traceChannel, stage, kind);
    this.requestTrace?.failAttempt(performance.now(), stage, kind, code, details);
  }

  recordPreDispatchFailure(
    channel: { id: string; name: string },
    code: string,
    kind: ChannelFailureKind,
    timing?: ReturnType<typeof createTransportTiming>,
    id?: string,
    startedAt?: number,
  ): void {
    this.deps.metrics.recordChannelFailure(channel.name, "pre_dispatch", kind);
    if ((!this.deps.traceQueue && !this.deps.recordInferenceRequest) || !this.requestTrace) return;
    const at = performance.now();
    const attemptId = id ?? fastUuid();
    const policy = this.reservationPolicies.get(attemptId);
    if (this.deps.recordInferenceRequest)
      this.attempts.set(attemptId, {
        order: this.attempts.get(attemptId)?.order ?? this.attempts.size + 1,
        channel: channel.name,
        channel_id: channel.id,
        dispatch: "not_sent",
        ...(policy && { reservation_policy: policy }),
        gateway_error: { code: logErrorCode(code) ?? "request_failed", stage: "pre_dispatch" },
      });
    this.requestTrace.recordPreDispatchFailure(
      attemptId,
      channel.name,
      startedAt ?? at,
      at,
      code,
      kind,
      timing?.values ?? createTransportTiming().values,
    );
  }

  emitAccessLog(
    status: number,
    errorCode: string | null,
    errorMessage: string | null = null,
  ): void {
    if (this.logged) return;
    if (this.awaitingBridgeResponse && status >= 400 && status !== 499 && !this.clientTerminalError)
      return;
    this.logged = true;
    if (this.publicLog?.trackDelivery)
      this.publicLog.successTerminal = status === 200 && !errorCode && !this.clientTerminalError;
    const ended = performance.now();
    const durationMs = ended - this.requestStart;
    const clientCancelled = status === 499 && errorCode === "client_aborted";
    if (this.routingModel) {
      const outcome = clientCancelled
        ? "cancelled"
        : status >= 200 && status < 300 && !errorCode
          ? "complete"
          : status < 500 && status !== 429
            ? "rejected"
            : "failed";
      if (outcome === "cancelled" && this.routingAttempt) this.routingAttempt.outcome = outcome;
      this.deps.metrics.routing.observeDelivery(
        this.routingModel,
        this.logStream ? "stream" : "unary",
        outcome,
        durationMs / 1000,
      );
    }
    if (
      !errorCode &&
      !this.requestTrace &&
      !this.waitingForFirstText &&
      !this.deps.metrics.isAccessLogEnabled &&
      !this.deps.recordInferenceRequest
    ) {
      this.deps.metrics.observeRequestFast(
        this.operation,
        status,
        this.logChannel,
        durationMs,
        this.logTtftMs,
      );
      this.finishRoutingAttempt();
      return;
    }
    this.stopWaitingForFirstText();
    try {
      if (
        errorCode &&
        /^(?:upstream_|invalid_upstream|provider_|unexpected_trailing_event$|missing_usage$)/.test(
          errorCode,
        )
      ) {
        this.recordAttemptFailure(errorCode);
      }
      if (this.requestTrace) {
        this.requestTrace.endAttempt(ended);
        const measurement = this.requestTrace.measurement;
        if (this.traceProtocol && this.deps.config.traceMetrics)
          this.deps.metrics.observeStreamPhases(this.operation, status, measurement);
        if (this.deps.traceQueue && this.logBillingAccountId) {
          const captured = this.requestTrace.completedAttempts;
          const traceLimit = this.deps.config.traceExport?.maxAttempts ?? captured.attempts.length;
          const overflow = Math.max(0, captured.attempts.length - traceLimit);
          this.deps.traceQueue.offer({
            traceId: this.trace.traceId,
            spanId: this.trace.spanId,
            ...(this.trace.parentSpanId ? { parentSpanId: this.trace.parentSpanId } : {}),
            requestId: this.requestId,
            billingAccountId: this.logBillingAccountId,
            model: this.logModel,
            operation: this.operation,
            status,
            firstTextTracked: this.traceProtocol !== null,
            error: logErrorCode(errorCode),
            origin: performance.timeOrigin,
            start: this.requestStart,
            end: ended,
            ...(measurement.enqueued === undefined ? {} : { enqueued: measurement.enqueued }),
            ...(measurement.admission ? { admission: measurement.admission } : {}),
            ...captured,
            ...(overflow
              ? {
                  attempts: [
                    ...captured.attempts.slice(0, traceLimit - 1),
                    captured.attempts.at(-1)!,
                  ],
                  omittedAttempts: captured.omittedAttempts + overflow,
                }
              : {}),
          });
        }
      }
    } catch {
      this.deps.metrics.traceCaptureFailures++;
    }
    const record = this.publicLog?.record ?? this.deps.recordInferenceRequest;
    if (record) {
      const attempts = this.requestTrace?.completedAttempts.attempts ?? [];
      const lastAttempt = attempts.at(-1);
      const channel = this.logChannel ?? lastAttempt?.channel ?? null;
      const active = this.activeAttemptId ? this.attempts.get(this.activeAttemptId) : undefined;
      const isFailure = status >= 400 || Boolean(errorCode);
      const terminalErrorCode =
        this.clientTerminalError ?? (this.clientSse ? undefined : logErrorCode(errorCode));
      const snapshots = [...this.attempts.keys()].flatMap((id) => {
        const attempt = this.attemptSnapshot(id);
        return attempt ? [attempt] : [];
      });
      record(
        {
          request_id: this.requestId,
          billing_request_id: this.logBillingRequestId,
          billing_account_id: this.logBillingAccountId,
          api_key_id: this.logApiKeyId,
          enterprise_member_id: this.logEnterpriseMemberId,
          started_at: new Date(performance.timeOrigin + this.requestStart).toISOString(),
          duration_ms: Math.round(durationMs),
          operation: this.operation,
          model: this.logModel,
          channel,
          channel_id: this.logChannelId,
          failure_kind: isFailure
            ? (this.logFailureKind ?? classifyRequestFailureKind(errorCode, status))
            : null,
          status,
          error_code: logErrorCode(errorCode),
          error_message:
            status >= 400 || errorCode
              ? (errorMessage ??
                active?.gateway_error?.message ??
                (lastAttempt?.channel === channel
                  ? (lastAttempt?.providerError?.summary ?? null)
                  : null))
              : null,
          attempts: attempts.map((attempt) => ({
            id: attempt.id,
            channel: attempt.channel,
            status: attempt.status ?? null,
            error_code: logErrorCode(attempt.providerError?.code ?? attempt.error ?? null),
            error_message: attempt.providerError?.summary ?? null,
          })),
          response_id: this.logResponseId,
          ...(this.logResponseIdDigest && { response_id_digest: this.logResponseIdDigest }),
          app_referer: this.logAppReferer,
          app_title: this.logAppTitle,
          tags: this.logTags,
          diagnostics: {
            outcome: clientCancelled
              ? "cancelled"
              : isFailure
                ? "failed"
                : (active?.adapted_finish_reasons ?? active?.finish_reasons)?.some(
                      ({ category }) => category === "length",
                    )
                  ? "truncated"
                  : "succeeded",
            client_http_status:
              clientCancelled && this.clientSse !== "relayed"
                ? null
                : this.clientSse
                  ? 200
                  : status,
            client_transport: this.clientSse ? "sse" : "http",
            ...(this.clientParameters && { client_parameters: this.clientParameters }),
            ...(this.businessOutput && { business_output: true }),
            ...(status === 402 &&
              this.budgetRejection && { budget_rejection: this.budgetRejection }),
            ...(this.videoTask && { video_task: this.videoTask }),
            ...(terminalErrorCode &&
              !clientCancelled && { terminal_error_code: terminalErrorCode }),
          },
        },
        snapshots,
      );
    }
    this.finishRoutingAttempt();
    if (!this.deps.metrics.isAccessLogEnabled) {
      this.deps.metrics.observeRequestFast(
        this.operation,
        status,
        this.logChannel,
        durationMs,
        this.logTtftMs,
      );
      return;
    }
    this.deps.metrics.observeRequest({
      trace_id: this.trace.traceId,
      request_id: this.requestId,
      billing_account_id: this.logBillingAccountId,
      model: this.logModel,
      operation: this.operation,
      stream: this.logStream,
      channel: this.logChannel,
      status,
      attempts: this.logAttempts,
      failover: this.logFailover,
      moderation_blocked: this.logModBlocked,
      duration_ms: durationMs,
      ttft_ms: this.logTtftMs,
      ...(this.requestTrace && this.traceProtocol
        ? { first_text_trace: this.requestTrace.record(this.trace.spanId) }
        : {}),
      ...(this.logTokenizer ? { tokenizer: this.logTokenizer } : {}),
      ...(this.logUsageSource ? { usage_source: this.logUsageSource } : {}),
      error_code: errorCode,
    });
  }
}
