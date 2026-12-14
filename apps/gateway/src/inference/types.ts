import type { UpstreamSemanticErrorKind } from "@gateway/ai";
import type { RecordInferenceRequest } from "../inference-request-log.ts";
import type { Operation } from "@gateway/ai/values";
import type {
  ApiKeyRecord,
  ConfigSnapshot,
  createAsyncTasksRepository,
  createLedgerEngine,
  createTokenizerBoundStore,
  ModelRecord,
  BillingAccountRecord,
} from "@gateway/ledger";
import type { PluginPipelineEngine, WasmRuntimeExecutor } from "@gateway/plugin-engine";
import type {
  Lifecycle,
  SmartRouter,
  VertexTokens,
  ClusterCoordinator,
  createTransport,
} from "@gateway/runtime";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { GatewayConfig } from "../config.ts";
import type { ConsoleAdmissionCheck } from "../console-admission.ts";
import type { ProxyRuntimeState } from "../proxy-state.ts";
import type { GatewayMetrics, TraceContext } from "../observability.ts";
import type { createTraceQueue } from "../trace-queue.ts";
import type { SnapshotManager } from "../snapshot.ts";
import type { DeferredIngressIp } from "../public-ingress.ts";
import type { ChannelHealthCollector } from "../channel-health-collector.ts";
import type { InferenceRoutingPolicy } from "./routing-policy.ts";
import type { ProviderRoutingPreferences, StickyAffinityContext } from "./routing-extensions.ts";

export type InferenceFastHandoff = {
  preAuth?: {
    snap: ConfigSnapshot;
    key: ApiKeyRecord;
    billingAccount: BillingAccountRecord;
  };
  declaredSize?: number | undefined;
  deferredIngress?: DeferredIngressIp;
};

export interface InferenceContext {
  req: {
    raw: Request;
    query(name: string): string | undefined;
  };
  json(data: unknown, status?: ContentfulStatusCode, headers?: Record<string, string>): Response;
}

type LedgerEngine = ReturnType<typeof createLedgerEngine>;
type AsyncTasksRepo = ReturnType<typeof createAsyncTasksRepository>;
type Transport = ReturnType<typeof createTransport>;

export type ProxyDependencies = {
  config: GatewayConfig;
  tokenizerBounds?: ReturnType<typeof createTokenizerBoundStore>;
  checkConsoleAdmission: ConsoleAdmissionCheck;
  snapshot: SnapshotManager;
  ledger: LedgerEngine;
  asyncTasks?: AsyncTasksRepo;
  router: SmartRouter;
  routeQuarantine?: import("../route-quarantine.ts").RouteQuarantines;
  cluster: ClusterCoordinator;
  transport: Transport;
  vertexTokens: VertexTokens;
  pluginEngine: PluginPipelineEngine;
  wasmExecutor: WasmRuntimeExecutor | null;
  getTokenizerExecutor?: () => WasmRuntimeExecutor | null;
  lifecycle: Lifecycle;
  metrics: GatewayMetrics;
  healthCollector?: ChannelHealthCollector;
  traceQueue?: ReturnType<typeof createTraceQueue>;
  recordInferenceRequest?: RecordInferenceRequest;
  state: ProxyRuntimeState;
  bodyBufferBudget?: { reserve(bytes: number): () => void };
};
export type InferenceRequest = {
  c: InferenceContext;
  deps: ProxyDependencies;
  state: ProxyRuntimeState;
  requestId: string;
  operation: Operation;
  trace: TraceContext;
  requestStart: number;
  snap: ConfigSnapshot;
  key: ApiKeyRecord;
  billingAccount: BillingAccountRecord;
  model: ModelRecord;
  clientBody: Record<string, unknown>;
  multipartEntries: [string, string | File][] | undefined;
  isMultipartOp: boolean;
  isStream: boolean;
  includeChatUsage: boolean;
  outputBound: number;
  maxOutputBound: number;
  initialChars: number | undefined;
  routing: InferenceRoutingPolicy;
  firstByteDeadlineMs: number | null;
  maxStreamDurationMs: number;
  providerPrefs?: ProviderRoutingPreferences | undefined;
  explicitProviderPrefs?: ProviderRoutingPreferences | undefined;
  stickyKey?: string | undefined;
  stickyAffinity?: StickyAffinityContext | undefined;
  fallbackModels?: readonly string[] | undefined;
  routedFromFallback?: boolean | undefined;
  fallbackReason?: UpstreamSemanticErrorKind | undefined;
  hasContextWindowFallback?: boolean | undefined;
  hasContentPolicyFallback?: boolean | undefined;
  includeUsageCost?: boolean | undefined;
  identityBody?: Record<string, unknown> | undefined;
  identityModel?: string | null;
  appReferer?: string | undefined;
  appTitle?: string | undefined;
  requestTags?: readonly string[] | undefined;
};
