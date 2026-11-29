import type { PluginRecord, WasmPluginManifest } from "@gateway/ledger";
import type { ChatFinishEvidence, TokenizerSequence } from "@gateway/protocol";
import { WasmCapacityError, WasmPluginFaultError } from "./wasm-host.ts";
import type { WasmRuntimeExecutor } from "./types.ts";
import { verifyCachedPluginIntegrity } from "./wasm-integrity.ts";

export type TokenizerInput = {
  scope: "completed" | "interrupted";
  request?: string;
  output_sequences?: TokenizerSequence[];
  chat_finish_reasons?: ChatFinishEvidence[];
};

export type TokenizerCounts = { input_tokens?: number; output_tokens?: number };

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

export async function invokeTokenizer(
  executor: WasmRuntimeExecutor | null,
  plugin: PluginRecord,
  input: TokenizerInput,
  options: { signingKey: string | undefined; signal: AbortSignal; tenantId?: string },
): Promise<TokenizerCounts> {
  options.signal.throwIfAborted();
  const fault = (message: string) => new WasmPluginFaultError("wasm_execution_failed", message);
  if (plugin.capability !== "TOKENIZER" || plugin.kind !== "WASM" || !plugin.wasm_bytes)
    throw fault("Tokenizer revision has no WASM binary");
  if (!verifyCachedPluginIntegrity(plugin, options.signingKey).ok)
    throw fault("Tokenizer revision failed integrity verification");
  if (!executor) throw new WasmCapacityError("wasm_queue_full", "Tokenizer runtime unavailable");
  const manifest = plugin.manifest as Partial<WasmPluginManifest>;
  const maxInput = manifest.max_input_bytes ?? 256 * 1024;
  if ((input.request?.length ?? 0) > maxInput) throw fault("Tokenizer input exceeds byte limit");
  const payload = encoder.encode(JSON.stringify(input));
  if (payload.length > maxInput) throw fault("Tokenizer input exceeds byte limit");

  executor.compile(plugin.id, plugin.digest, plugin.wasm_bytes);
  const raw = await executor.invoke(plugin.id, "count_tokens", payload, {
    priority: "egress",
    fuelBudget: manifest.fuel_budget ?? 5_000_000,
    maxMemoryBytes: manifest.max_memory_bytes ?? 32 * 1024 * 1024,
    signal: options.signal,
    transferInput: true,
    ...(options.tenantId ? { tenantId: options.tenantId } : {}),
  });
  options.signal.throwIfAborted();
  if (raw.byteLength > 1024) throw fault("Tokenizer result exceeds byte limit");
  let result: unknown;
  try {
    result = JSON.parse(decoder.decode(raw));
  } catch {
    throw fault("Tokenizer returned invalid JSON");
  }
  if (!result || typeof result !== "object" || Array.isArray(result))
    throw fault("Tokenizer result must be an object");
  const counts: TokenizerCounts = {};
  for (const [field, value] of Object.entries(result as Record<string, unknown>)) {
    if (
      (field !== "input_tokens" && field !== "output_tokens") ||
      typeof value !== "number" ||
      !Number.isSafeInteger(value) ||
      value < 0
    )
      throw fault("Tokenizer returned an invalid token count");
    if (
      (field === "input_tokens" && input.request !== undefined) ||
      (field === "output_tokens" && input.output_sequences !== undefined)
    )
      counts[field] = value;
  }
  return counts;
}
