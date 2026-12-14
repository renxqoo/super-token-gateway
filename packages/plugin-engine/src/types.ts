import type { WasmProviderHook } from "@gateway/ai/values";
import type { ChargePolicy, PluginAuditEntry } from "@gateway/ledger";

export type PluginHook = "on_request" | "on_response" | "on_stream_chunk" | "on_stream_end";
export type ProviderHook = WasmProviderHook;
export type WasmCallableHook = PluginHook | ProviderHook | "count_tokens";

export type PluginOutcomeKind = "content_decision" | "plugin_fault" | "host_capacity";

export type PluginDecision =
  | {
      action: "PASS";
      outcome_kind?: PluginOutcomeKind;
      fail_open_bypassed?: boolean;
      fault_code?: string;
    }
  | {
      action: "TRANSFORM";
      text: string;
      outcome_kind?: "content_decision";
    }
  | {
      action: "BLOCK";
      rule_code: string;
      http_status?: number;
      safe_message?: string;
      outcome_kind?: PluginOutcomeKind;
    };

export type PluginHookInput = {
  hook: PluginHook;
  request_id: string;
  billing_account_id: string;
  model: string;
  operation: string;
  text: string;
  final?: boolean;
};

export type WasmInvokePriority = "ingress" | "egress";

export type WasmInvokeOptions = {
  fuelBudget: number;
  maxMemoryBytes: number;
  signal?: AbortSignal;
  priority?: WasmInvokePriority;
  tenantId?: string;
  compileTimeoutMs?: number;
  transferInput?: boolean;
};

export type WasmExecutorStats = {
  runtime: "wasmtime" | "mock";
  poolSize: number;
  active: number;
  queued: number;
  queuedIngress: number;
  queuedEgress: number;
  rejectedTotal: number;
  shedTotal: number;
  timeoutTotal: number;
  trapTotal: number;
  compileTotal: number;
};

export type WasmRuntimeExecutor = {
  readonly runtimeKind: "wasmtime" | "mock";
  compile(pluginId: string, digest: string, wasmBytes: Uint8Array): void;
  invoke(
    pluginId: string,
    hook: WasmCallableHook,
    input: Uint8Array,
    options: WasmInvokeOptions,
  ): Promise<Uint8Array>;
  acceptsEgress?(): boolean;
  selfCheck?(): Promise<void>;
  stats?(): WasmExecutorStats;
  close(): void;
};

export type PipelineExecutionResult = {
  blocked: boolean;
  text: string;
  rule_code?: string;
  http_status?: number;
  safe_message?: string;
  charge_policy: ChargePolicy;
  outcome_kind: PluginOutcomeKind;
  fail_open_count: number;
  audit: PluginAuditEntry[];
};
