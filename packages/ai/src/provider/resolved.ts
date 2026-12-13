import type { DeclarativeProviderConfig, WasmProviderConfig } from "./config.ts";

export type ProviderRetryKind =
  | "retryable"
  | "rate_limit"
  | "auth_error"
  | "quota_depleted"
  | "model_unavailable"
  | "client_error";

export type ProviderHealthScope = "route" | "channel" | "account";

export type WasmProviderRequestInput = {
  operation: string;
  upstream_model: string;
  stream: boolean;
  client_protocol: string | null;
  body: Record<string, unknown>;
  headers: Record<string, string>;
};

export type WasmProviderRequestOutput = {
  path: string;
  query?: Record<string, string>;
  headers?: Record<string, string>;
  body: Record<string, unknown>;
};

export type WasmProviderResponseInput = {
  operation: string;
  upstream_model: string;
  client_protocol: string | null;
  status: number;
  headers: Record<string, string>;
  body: unknown;
};

export type WasmProviderResponseOutput = {
  status?: number;
  body?: Record<string, unknown>;
  usage?: Record<string, unknown>;
  retry_kind?: ProviderRetryKind;
  health_scope?: ProviderHealthScope;
  retry_after_ms?: number;
  error_message?: string;
};

export type WasmProviderStreamInput = {
  operation: string;
  upstream_model: string;
  client_protocol: string | null;
  event: string;
  data: string;
  state: string;
};

export type WasmProviderStreamOutput = {
  chunks?: Record<string, unknown>[];
  usage?: Record<string, unknown>;
  done?: boolean;
  state?: string;
  retry_kind?: ProviderRetryKind;
  health_scope?: ProviderHealthScope;
  retry_after_ms?: number;
  error_message?: string;
};

export type WasmCallContext = { tenantId?: string; signal?: AbortSignal };

export type WasmProviderHooks = {
  adaptRequest(
    input: WasmProviderRequestInput,
    context: WasmCallContext,
  ): Promise<WasmProviderRequestOutput>;
  adaptResponse(
    input: WasmProviderResponseInput,
    context: WasmCallContext,
  ): Promise<WasmProviderResponseOutput>;
  adaptStreamEvent(
    input: WasmProviderStreamInput,
    context: WasmCallContext,
  ): Promise<WasmProviderStreamOutput>;
};

type ProviderIdentity = {
  name: string;
  version: string;
};

export type DeclarativeProvider = ProviderIdentity & {
  source: "builtin" | "db_pinned";
  plugin_id: string | null;
  kind: "DECLARATIVE";
  config: DeclarativeProviderConfig;
  deepSeekMessages: boolean;
};

export type WasmProvider = ProviderIdentity & {
  source: "db_pinned";
  plugin_id: string;
  kind: "WASM";
  config: WasmProviderConfig;
};

export type ResolvedProvider = DeclarativeProvider | WasmProvider;

export class ProviderCapacityError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ProviderCapacityError";
  }
}

export class ProviderPluginFaultError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ProviderPluginFaultError";
  }
}

export function requireWasmHooks(hooks: WasmProviderHooks | undefined): WasmProviderHooks {
  if (!hooks) {
    throw new ProviderCapacityError(
      "wasm_queue_full",
      "WASM runtime unavailable for provider plugin",
    );
  }
  return hooks;
}
