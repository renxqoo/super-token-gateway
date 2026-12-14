import type {
  CancelRegistrar,
  FastUpstreamResult,
  GatewayError,
  UpstreamTimingObserver,
} from "@gateway/contracts";
import type { Operation, Protocol, Usage } from "@gateway/ai/values";
import type { RequestFailureKind } from "@gateway/kernel";
import type {
  ChannelRecord,
  CommitTerminalInput,
  CommitTerminalResult,
  ConfigSnapshot,
  InferenceAttemptDiagnostic,
  PluginAuditEntry,
  RouteRecord,
  RouteQuarantineReason,
  RouteQuarantineScope,
} from "@gateway/ledger";
import type { PluginPipelineEngine, WasmRuntimeExecutor } from "@gateway/plugin-engine";
import type {
  MatchedProviderError,
  PlaintextStats,
  SSEEvent,
  PreparedUpstreamRequest,
  UpstreamSemanticErrorKind,
} from "@gateway/ai";
import type { ChannelHealthCollector } from "../../channel-health-collector.ts";
import type {
  ChannelFailureKind,
  ChannelFailureStage,
  ProviderErrorDetail,
  RoutingDispatch,
  RoutingOutcome,
  TokenizerObservation,
} from "./observation.ts";
import type { TraceHeaders } from "./response/http.ts";

export type AttemptOutcome = "FAILED" | "UNKNOWN";
export type RetryAttempt = {
  outcome: AttemptOutcome;
  error: GatewayError;
  estimatedInputTokens?: number | undefined;
  retryAfterMs?: number | undefined;
  failureKind?: RequestFailureKind | undefined;
  semanticFallback?: UpstreamSemanticErrorKind | undefined;
};
export type HoldDisposition = "release" | "unknown";

export type DeadlineScheduler = {
  schedule(timeoutMs: number, onExpire: () => void): () => void;
  scheduleCoarse(timeoutMs: number, onExpire: () => void): () => void;
};

export type AttemptServices = {
  readonly config: {
    readonly maxBodyBytes: number;
    readonly pluginSigningPublicKeyPem?: string | undefined;
    readonly streamIdleTimeoutMs?: number | undefined;
    readonly streamEstimatedSettlement?: boolean | undefined;
  };
  readonly metrics: {
    activeStreams: number;
    readonly isAccessLogEnabled: boolean;
    recordUpstreamError(channel: string, kind: string): void;
    recordPlatformAbsorb(billingAccountId: string, supplierAtoms: string): void;
  };
  readonly router: {
    recordThroughput(channelId: string, outputTokens: number, durationMs: number): void;
  };
  readonly healthCollector?: ChannelHealthCollector | undefined;
  readonly snapshot: { pluginRevisionSignal(id: string): AbortSignal };
  readonly transport: { bufferedBody(response: Response): Uint8Array | undefined };
  readonly pluginEngine: Pick<
    PluginPipelineEngine,
    "hasActiveHook" | "runUnary" | "createStreamSession"
  >;
  readonly wasmExecutor: WasmRuntimeExecutor | null;
  readonly getTokenizerExecutor?: (() => WasmRuntimeExecutor | null) | undefined;
  readonly asyncTasks?: object | undefined;
};

export type AttemptRequest = {
  readonly c: {
    readonly req: { readonly raw: Request };
    json(data: unknown, status?: number, headers?: Record<string, string>): Response;
  };
  readonly deps: AttemptServices;
  readonly snap: Pick<ConfigSnapshot, "plugins" | "revokedPlugins">;
  readonly state: {
    readonly deadlines: DeadlineScheduler;
    readonly adaptiveRouting?: { observeChannel(channelId: string, complete: boolean): void };
  };
  readonly requestId: string;
  readonly operation: Operation;
  readonly trace: TraceHeaders;
  readonly billingAccount: { readonly id: string; readonly currency: string };
  readonly model: { readonly name: string };
  readonly clientBody: Record<string, unknown>;
  readonly isMultipartOp: boolean;
  readonly isStream: boolean;
  readonly includeChatUsage: boolean;
  readonly includeUsageCost?: boolean | undefined;
  readonly hasContextWindowFallback?: boolean | undefined;
  readonly hasContentPolicyFallback?: boolean | undefined;
  readonly maxStreamDurationMs: number;
};

export type AttemptAdmission = {
  readonly videoAdmissionRetained: boolean;
  quotaLost(includeChannel?: boolean): boolean;
  clientCancelled(): boolean;
  onDelivery(chunk: Uint8Array | "buffered", delivered: () => void): void;
  interrupted(includeChannel?: boolean): boolean;
  serverInterrupted(includeChannel?: boolean): boolean;
  admissionError(quotaLost: boolean): GatewayError;
  serverAdmissionError(quotaLost: boolean): GatewayError;
  setVideoAdmissionRetained(retain: boolean): void;
  clearChannelLimit(): void;
  setAbortNotify(fn: ((reason: unknown) => void) | null): void;
  clearAbortNotifyIf(fn: (reason: unknown) => void): void;
  handToStream(): () => void;
  link(
    sources: readonly (AbortSignal | undefined)[],
    includeChannelPermit?: boolean,
    attachToRequest?: boolean,
  ): { signal: AbortSignal; trigger: (reason: unknown) => void; dispose: () => void };
};

export type AttemptSignals = {
  readonly aborted: boolean;
  readonly reason: unknown;
  readonly hasPostDispatchGrace: boolean;
  readonly abort: (reason: unknown) => void;
  readonly onCancelRegister: CancelRegistrar;
  readonly dispose: () => void;
  signal(): AbortSignal;
  enablePostDispatchClientAbortGrace(graceMs: number): void;
  cancelTimeout(): void;
  finishExchange(): void;
};

export type AttemptAccounting = {
  readonly confirmDelivery?: boolean;
  readonly isSettled: boolean;
  readonly hasBusinessOutput: boolean;
  noteBusinessOutput(): void;
  reviewUnconfirmedDelivery(): Promise<void>;
  readonly unknownAttempt: boolean;
  readonly heldLimits: { customerAtoms: bigint; supplierAtoms: bigint };
  finalizeHold(mode: HoldDisposition): Promise<boolean>;
  finishFailedRequest(): Promise<boolean>;
  noteUnknownAttempt(): void;
  noteRejectedAttempt(): void;
  setDispatched(value: boolean): void;
};

export type AttemptTrace = {
  observeHeaders(status: number): void;
  bindProviderRequestId(id: string): void;
  markUpstreamFirstText(): void;
  markFirstTextEnqueued(): void;
  observeEnqueued(chunk: Uint8Array): boolean;
  observeUpstream(events: readonly SSEEvent[], source: Protocol | null): void;
};

export type AttemptTelemetry = {
  confirmUpstreamTerminal(event: string): void;
  observeAttempt(observation: Partial<InferenceAttemptDiagnostic>): void;
  observeGatewayError(code: string, message?: string, stage?: string): void;
  ensureGatewayError(code: string, message?: string): void;
  noteClientSse(kind: "buffered" | "relayed"): void;
  noteClientTerminalError(code: string): void;
  readonly requestTrace: AttemptTrace | undefined;
  readonly trackFirstText: boolean;
  readonly waitingForRoutingContent: boolean;
  readonly routingProcessingStart: number | undefined;
  readonly transportObserver: UpstreamTimingObserver | undefined;
  emitAccessLog(status: number, errorCode: string | null, errorMessage?: string | null): void;
  recordAttemptFailure(
    code: string,
    kind?: ChannelFailureKind,
    details?: ProviderErrorDetail,
    stage?: ChannelFailureStage,
  ): void;
  setStage(stage: ChannelFailureStage): void;
  setLatency(latency: number): void;
  setResponseId(id: string | null): void;
  setFailureKind?(kind: RequestFailureKind | null): void;
  excludeRoutingProcessing(startedAt: number | undefined): void;
  noteRoutingOutcome(outcome: RoutingOutcome): void;
  noteRoutingDispatch(dispatch: RoutingDispatch): void;
  observeRoutingContent(): void;
  readonly firstContentMs?: number | undefined;
  observeRoutingUnaryBody(): void;
  noteEstimatedUsage(): void;
  noteObservedPartialUsage(): void;
  noteTokenizer(result: TokenizerObservation): void;
  moderationBlocked(): void;
};

export type StreamUsageEvidence = {
  observedUsage: Usage | undefined;
  inputChars: number | undefined;
  outputStats: PlaintextStats;
  tokenizerEstimate?: { input_tokens?: number; output_tokens?: number };
  streamCompleted: boolean;
  finalOutputUsage?: boolean;
  outputTokenFloor?: string | undefined;
  allowEstimation?: boolean;
  heldCustomerAtoms: bigint;
  heldSupplierAtoms: bigint;
};

export type ModerationUsageEvidence = {
  finalOutputUsage: boolean;
  outputStats: PlaintextStats;
  heldCustomerAtoms: bigint;
  heldSupplierAtoms: bigint;
};

export type AttemptPricing = {
  observeBoundUsage?: (usage: Usage | undefined) => Promise<void> | undefined;
  prepareShadowQuote?(): (
    usage: Usage,
    held: AttemptAccounting["heldLimits"],
  ) => Pick<
    TokenizerObservation,
    "validation" | "customer_atoms" | "supplier_atoms" | "customer_currency" | "supplier_currency"
  >;
  missingUsageDimensions(usage: Usage): string[];
  usageForOperation(
    rawUsage: Usage | undefined,
    deliveredImages: number | undefined,
    authorizedImages: number | undefined,
  ): Usage | null;
  estimatedStreamUsage(evidence: StreamUsageEvidence): { usage: Usage; estimated: boolean } | null;
  moderationFallback(
    observed: Usage | undefined,
    inputChars: number,
    outputChars: number,
    evidence: ModerationUsageEvidence,
  ): Usage | null;
};

export type AttemptCandidate = {
  readonly channel: Pick<ChannelRecord, "id" | "name"> & {
    readonly routing_policy?: Record<string, unknown> | undefined;
  };
  readonly route: Pick<RouteRecord, "upstream_model" | "adapter_overrides" | "plugin_pipeline">;
};

export type SettlementDetails = Pick<
  CommitTerminalInput,
  "usage" | "plugin_audit" | "charge_policy" | "moderation_blocked"
> & {
  async_task?: Omit<NonNullable<CommitTerminalInput["async_task"]>, "id">;
  terminalDelivery?: boolean;
  pendingUsage?: boolean;
  allowAfterClientAbort?: boolean;
  noBusinessOutput?: boolean | undefined;
};

export type SettlementReceipt = Extract<CommitTerminalResult, { ok: true }> | undefined;

export type AttemptSettle = (details: SettlementDetails) => Promise<SettlementReceipt>;

export type ChannelVerdictKind =
  "retryable" | "rate_limit" | "auth_error" | "quota_depleted" | "stream_interrupted";

export type ChannelOutcome = {
  succeed(latencyMs: number): void;
  fail(kind: ChannelVerdictKind, retryAfterMs: number | undefined, latencyMs: number): void;
  release(): void;
};

export type HeldChannelOutcome = ChannelOutcome & {
  readonly probing: boolean;
  readonly resolved: boolean;
};

export type AttemptRouting = {
  persistQuarantine?:
    | ((
        reason: RouteQuarantineReason,
        scope: RouteQuarantineScope,
        delayMs: number,
      ) => Promise<void>)
    | undefined;
  rejectedOutcome(notExecuted?: boolean): AttemptOutcome;
  releaseBackups(): void;
  readonly channel: ChannelOutcome;
  holdChannel(): HeldChannelOutcome;
};

export type AttemptDiagnostics = {
  describeFailure: ((body?: unknown) => ProviderErrorDetail | undefined) | undefined;
  describeEventFailure: ((data: string) => ProviderErrorDetail | undefined) | undefined;
  observePreludeCorrelation?: (events: readonly SSEEvent[]) => void;
  observeResponse(
    body: Record<string, unknown> | undefined,
    event?: string,
    error?: MatchedProviderError,
    adapted?: Operation,
  ): void;
};

export type AttemptContext = AttemptRouting &
  AttemptDiagnostics & {
    request: AttemptRequest;
    resources: AttemptAdmission;
    telemetry: AttemptTelemetry;
    accounting: AttemptAccounting;
    attempt: AttemptSignals;
    candidate: AttemptCandidate;
    pricing: AttemptPricing;
    prepared: PreparedUpstreamRequest;
    pluginSignal: AbortSignal;
    upstreamResp: Response | null;
    fastResult: FastUpstreamResult;
    upstreamStatus: number;
    deferRateLimitCooldown?: boolean | undefined;
    isFailover?: boolean | undefined;
    upstreamContentType: string;
    isUpstreamSse: boolean;
    isUpstreamJson: boolean;
    isFakeJsonOnStream: boolean;
    latencyMs: number;
    startedAt: number;
    chars: number | undefined;
    authorizedImages: number | undefined;
    preRequestAudit: PluginAuditEntry[];
    settle: AttemptSettle;
  };
