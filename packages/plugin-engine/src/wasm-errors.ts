import { ProviderCapacityError, ProviderPluginFaultError } from "@gateway/ai";

export const DEFAULT_MAX_MEMORY = 32 * 1024 * 1024;

export const DEFAULT_FUEL = 2_000_000;

export class WasmCapacityError extends ProviderCapacityError {
  declare readonly code:
    "wasm_queue_full" | "wasm_ingress_shed" | "wasm_queue_timeout" | "wasm_pool_limit";
  constructor(
    code: "wasm_queue_full" | "wasm_ingress_shed" | "wasm_queue_timeout" | "wasm_pool_limit",
    message: string,
  ) {
    super(code, message);
    this.name = "WasmCapacityError";
  }
}

export class WasmPluginFaultError extends ProviderPluginFaultError {
  declare readonly code:
    "wasm_execution_failed" | "wasm_timeout" | "wasm_compile_failed" | "wasm_memory_limit";
  constructor(
    code: "wasm_execution_failed" | "wasm_timeout" | "wasm_compile_failed" | "wasm_memory_limit",
    message: string,
  ) {
    super(code, message);
    this.name = "WasmPluginFaultError";
  }
}
