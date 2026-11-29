import type {
  ChargePolicy,
  PluginAuditEntry,
  PluginRecord,
  WasmPluginManifest,
} from "@gateway/ledger";
import type { PluginDecision, PluginHook, PluginHookInput, PluginOutcomeKind } from "./types.ts";
import { sliceTailForMaxBytes } from "./pipeline-text.ts";

const DEFAULT_MAX_WINDOW_BYTES = 4096;

export type ResolvedStep = {
  plugin: PluginRecord;
  chargePolicy: ChargePolicy;
};

type StreamStage = {
  mode: "WASM" | "HOLD_UNTIL_APPROVED" | "STREAM_AND_CUTOFF";
  steps: ResolvedStep[];
  buffer: string;
  lastFlush: number;
  lookahead: number;
  chunk: boolean;
  end: boolean;
  windowChars: number;
  windowMs: number;
  bufferLimit: number;
  pending?: Promise<string | null>;
};

type StreamBlock = {
  rule_code: string;
  http_status: number;
  safe_message: string;
  charge_policy: ChargePolicy;
  outcome_kind: PluginOutcomeKind;
};

export function createContentStreamSession(
  resolved: ResolvedStep[],
  meta: { request_id: string; billing_account_id: string; model: string; operation: string },
  onAbortUpstream: () => void,
  signal: AbortSignal | undefined,
  invokeSingle: (
    step: ResolvedStep,
    input: PluginHookInput,
    signal?: AbortSignal,
  ) => Promise<{ decision: PluginDecision; latencyUs: number }>,
) {
  const audit: PluginAuditEntry[] = [];
  const auditByAction = new Map<string, PluginAuditEntry>();
  let failOpenCount = 0;
  let blockedState: StreamBlock | undefined;

  const stages: StreamStage[] = [];
  let stage: StreamStage | undefined;
  for (const step of resolved) {
    const webhook = step.plugin.webhook_config;
    const mode =
      step.plugin.kind === "WASM" ? "WASM" : (webhook?.stream_mode ?? "HOLD_UNTIL_APPROVED");
    const manifest = step.plugin.manifest as Partial<WasmPluginManifest>;
    const hooks = manifest.hooks;
    const allHooks = mode === "WASM" || !Array.isArray(hooks) || hooks.length === 0;
    const chunk = allHooks || hooks.includes("on_stream_chunk");
    const end = allHooks || hooks.includes("on_stream_end");
    if (!chunk && !end) continue;
    if (stage?.mode !== mode || stage.chunk !== chunk || stage.end !== end) {
      stage = {
        mode,
        steps: [],
        buffer: "",
        lastFlush: performance.now(),
        lookahead: 0,
        chunk,
        end,
        windowChars: Infinity,
        windowMs: Infinity,
        bufferLimit: Infinity,
      };
      stages.push(stage);
    }
    stage.steps.push(step);
    if (mode === "WASM") {
      stage.lookahead = Math.min(
        DEFAULT_MAX_WINDOW_BYTES,
        Math.max(stage.lookahead, manifest.window_bytes ?? 0),
      );
    } else {
      stage.bufferLimit = Math.min(stage.bufferLimit, webhook?.max_buffer_bytes ?? 4096);
      stage.windowChars = Math.min(stage.windowChars, webhook?.window_chars ?? 256);
      stage.windowMs = Math.min(stage.windowMs, webhook?.window_ms ?? 300);
    }
  }
  let cutoffWindowChars = Infinity;
  let cutoffWindowMs = Infinity;
  let cutoffWindowBytes = Infinity;
  for (const step of stages) {
    if (step.mode !== "STREAM_AND_CUTOFF" || !step.chunk) continue;
    cutoffWindowChars = Math.min(cutoffWindowChars, step.windowChars);
    cutoffWindowMs = Math.min(cutoffWindowMs, step.windowMs);
    cutoffWindowBytes = Math.min(cutoffWindowBytes, step.bufferLimit);
  }
  let cutoffTail: Promise<string | null> | undefined;
  const cutoffAbort = stages.some((stage) => stage.mode === "STREAM_AND_CUTOFF")
    ? new AbortController()
    : undefined;
  const sessionSignal =
    cutoffAbort && signal
      ? AbortSignal.any([signal, cutoffAbort.signal])
      : (cutoffAbort?.signal ?? signal);

  function blockStream(block: StreamBlock): void {
    if (blockedState) return;
    blockedState = block;
    cutoffAbort?.abort(new Error("Stream moderation blocked"));
    onAbortUpstream();
  }

  function boundedBufferBytes(text: string, limit: number, threshold = limit): number | null {
    if (text.length * 3 < threshold) return 0;
    const bytes = Buffer.byteLength(text);
    if (bytes <= limit) return bytes;
    blockStream({
      rule_code: "webhook_buffer_limit",
      http_status: 503,
      safe_message: "Stream moderation buffer limit exceeded",
      charge_policy: "PLATFORM_ABSORB",
      outcome_kind: "host_capacity",
    });
    return null;
  }

  const runStepList = async (
    stepList: ResolvedStep[],
    requestedHook: PluginHook,
    text: string,
    isFinal: boolean,
    unreviewedWasmTail = false,
  ): Promise<string | null> => {
    let current = text;
    let needsChunkReview = unreviewedWasmTail;
    for (const step of stepList) {
      if (blockedState) return null;
      let hook = requestedHook;
      if (hook === "on_stream_end" && step.plugin.kind === "WASM") {
        const hooks = (step.plugin.manifest as Partial<WasmPluginManifest>).hooks;
        if (Array.isArray(hooks) && !hooks.includes(hook)) {
          if (!needsChunkReview || !hooks.includes("on_stream_chunk")) continue;
          hook = "on_stream_chunk";
        }
      }
      const { decision, latencyUs } = await invokeSingle(
        step,
        {
          hook,
          request_id: meta.request_id,
          billing_account_id: meta.billing_account_id,
          model: meta.model,
          operation: meta.operation,
          text: current,
          final: isFinal,
        },
        sessionSignal,
      );
      const outcomeKind: PluginOutcomeKind = decision.outcome_kind ?? "content_decision";
      const failOpen = Boolean(decision.action === "PASS" && decision.fail_open_bypassed);
      if (failOpen) failOpenCount++;
      const auditKey = `${step.plugin.id}:${hook}:${decision.action}:${outcomeKind}:${failOpen}`;
      const previous = auditByAction.get(auditKey);
      if (previous) {
        previous.executions = (previous.executions ?? 1) + 1;
        previous.latency_us += latencyUs;
      } else {
        const entry: PluginAuditEntry = {
          plugin_id: step.plugin.id,
          version: step.plugin.version,
          hook,
          action: decision.action,
          outcome_kind: outcomeKind,
          ...(failOpen ? { fail_open: true } : {}),
          ...(decision.action === "BLOCK"
            ? { rule_code: decision.rule_code }
            : decision.action === "PASS" && decision.fault_code
              ? { rule_code: decision.fault_code }
              : {}),
          latency_us: latencyUs,
          executions: 1,
        };
        auditByAction.set(auditKey, entry);
        audit.push(entry);
      }
      if (decision.action === "TRANSFORM") {
        if (requestedHook === "on_stream_end" && decision.text !== current) {
          needsChunkReview = true;
        }
        current = decision.text;
      } else if (decision.action === "BLOCK") {
        blockStream({
          rule_code: decision.rule_code,
          http_status: decision.http_status ?? 400,
          safe_message: decision.safe_message ?? "Content blocked",
          charge_policy: outcomeKind === "content_decision" ? step.chargePolicy : "PLATFORM_ABSORB",
          outcome_kind: outcomeKind,
        });
        return null;
      }
    }
    return current;
  };

  async function enqueueCutoff(stage: StreamStage): Promise<void> {
    if (stage.pending) await stage.pending;
    if (blockedState) return;
    const buffer = stage.buffer;
    stage.buffer = "";
    stage.lastFlush = performance.now();
    const review = () => runStepList(stage.steps, "on_stream_chunk", buffer, false);
    cutoffTail = cutoffTail ? cutoffTail.then(review) : review();
    stage.pending = cutoffTail;
    void cutoffTail.catch(() => undefined);
  }

  function result(emit: string): {
    emit: string;
    blocked: boolean;
    rule_code?: string;
    http_status?: number;
    safe_message?: string;
    charge_policy: ChargePolicy;
    outcome_kind: PluginOutcomeKind;
    fail_open_count: number;
    audit: PluginAuditEntry[];
  } {
    return {
      emit: blockedState ? "" : emit,
      blocked: Boolean(blockedState),
      charge_policy: "CHARGE_CUSTOMER",
      outcome_kind: "content_decision",
      ...blockedState,
      fail_open_count: failOpenCount,
      audit,
    };
  }

  return {
    isBlocked(): boolean {
      return blockedState !== undefined;
    },

    async cancelPending(): Promise<void> {
      if (!cutoffTail) return;
      cutoffAbort?.abort(new Error("Stream moderation cancelled"));
      await cutoffTail.catch(() => undefined);
    },

    async push(text: string): Promise<{ emit: string; blocked: boolean }> {
      try {
        for (const [index, stage] of stages.entries()) {
          if (blockedState) break;
          if (stage.mode === "WASM") {
            const processed = await runStepList(
              stage.steps,
              "on_stream_chunk",
              stage.buffer + text,
              false,
            );
            if (processed === null) break;
            const { head, tail } = sliceTailForMaxBytes(processed, stage.lookahead);
            stage.buffer = tail;
            text = head;
          } else {
            const hold = stage.mode === "HOLD_UNTIL_APPROVED";
            if (!text) {
              if (hold) break;
              continue;
            }
            const buffer = stage.buffer + text;
            const flushBytes = hold || !stage.chunk ? stage.bufferLimit : cutoffWindowBytes;
            const bytes = boundedBufferBytes(buffer, stage.bufferLimit, flushBytes);
            if (bytes === null) break;
            stage.buffer = buffer;
            const now = performance.now();
            const shouldFlush =
              stage.chunk &&
              (buffer.length >= (hold ? stage.windowChars : cutoffWindowChars) ||
                bytes >= flushBytes ||
                now - stage.lastFlush >= (hold ? stage.windowMs : cutoffWindowMs) ||
                /[.!?\n。！？]$/.test(buffer));
            if (shouldFlush) {
              if (hold) {
                stage.buffer = "";
                stage.lastFlush = now;
                text = (await runStepList(stage.steps, "on_stream_chunk", buffer, false)) ?? "";
              } else {
                for (let before = 0; before < index && !blockedState; before++) {
                  const earlier = stages[before]!;
                  if (earlier.mode === "STREAM_AND_CUTOFF" && earlier.chunk && earlier.buffer) {
                    await enqueueCutoff(earlier);
                  }
                }
                if (blockedState) break;
                await enqueueCutoff(stage);
              }
            } else if (hold) {
              text = "";
            }
          }
          if (!text) break;
        }
      } catch (error) {
        if (!blockedState) throw error;
      }
      return { emit: blockedState ? "" : text, blocked: Boolean(blockedState) };
    },

    async finalize() {
      if (cutoffTail) {
        try {
          await cutoffTail;
        } catch (error) {
          if (!blockedState) throw error;
        }
      }
      let text = "";
      for (const stage of stages) {
        if (blockedState) break;
        const batch = stage.buffer + text;
        stage.buffer = "";
        if (stage.mode !== "WASM" && boundedBufferBytes(batch, stage.bufferLimit) === null) break;
        if (
          !batch &&
          (stage.mode !== "WASM" ||
            !stage.steps.some(({ plugin }) => {
              const hooks = (plugin.manifest as Partial<WasmPluginManifest>).hooks;
              return !hooks || hooks.includes("on_stream_end");
            }))
        )
          continue;
        const processed = await runStepList(
          stage.steps,
          stage.end ? "on_stream_end" : "on_stream_chunk",
          batch,
          true,
          text.length > 0,
        );
        if (stage.mode !== "STREAM_AND_CUTOFF") text = processed ?? "";
      }
      return result(text);
    },
  };
}
