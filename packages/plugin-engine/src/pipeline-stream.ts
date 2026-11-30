import type {
  ChargePolicy,
  PluginAuditEntry,
  PluginRecord,
  WasmPluginManifest,
} from "@gateway/ledger";
import type { PluginDecision, PluginHook, PluginHookInput, PluginOutcomeKind } from "./types.ts";
import { sliceTailForMaxBytes, splitChunkForMaxBytes } from "./pipeline-text.ts";

const DEFAULT_MAX_WINDOW_BYTES = 4096;
export const DEFAULT_WEBHOOK_BUFFER_BYTES = 4096;

export function pluginAuditEntry(
  step: ResolvedStep,
  hook: PluginHook,
  decision: PluginDecision,
  outcomeKind: PluginOutcomeKind,
  failOpen: boolean,
  latencyUs: number,
): PluginAuditEntry {
  return {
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
  };
}

export type ResolvedStep = {
  plugin: PluginRecord;
  chargePolicy: ChargePolicy;
};

type StreamStage = {
  mode: "WASM" | "HOLD_UNTIL_APPROVED" | "STREAM_AND_CUTOFF";
  steps: ResolvedStep[];
  buffer: string;
  carry: string;
  lastFlush: number;
  lookahead: number;
  chunk: boolean;
  end: boolean;
  windowChars: number;
  windowMs: number;
  bufferLimit: number;
  pending?: Promise<void>;
  scheduledInPush?: number;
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
  let positionPreserving = true;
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
    const groupCutoffChunks = mode === "STREAM_AND_CUTOFF" && chunk;
    const overlap = mode === "HOLD_UNTIL_APPROVED" && chunk ? (webhook?.overlap_bytes ?? 0) : 0;
    if (
      stage?.mode !== mode ||
      stage.chunk !== chunk ||
      overlap > 0 ||
      (mode !== "WASM" && stage.lookahead !== overlap) ||
      (!groupCutoffChunks && stage.end !== end)
    ) {
      stage = {
        mode,
        steps: [],
        buffer: "",
        carry: "",
        lastFlush: performance.now(),
        lookahead: overlap,
        chunk,
        end,
        windowChars: Infinity,
        windowMs: Infinity,
        bufferLimit: Infinity,
      };
      stages.push(stage);
    }
    stage.end ||= end;
    stage.steps.push(step);
    if (mode === "WASM") {
      stage.lookahead = Math.min(
        DEFAULT_MAX_WINDOW_BYTES,
        Math.max(stage.lookahead, manifest.window_bytes ?? 0),
      );
    } else {
      stage.bufferLimit = Math.min(
        stage.bufferLimit,
        webhook?.max_buffer_bytes ?? DEFAULT_WEBHOOK_BUFFER_BYTES,
      );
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
  const invalidOverlap = stages.some(
    ({ mode, lookahead, bufferLimit }) =>
      mode === "HOLD_UNTIL_APPROVED" &&
      (!Number.isInteger(lookahead) || lookahead < 0 || lookahead * 2 > bufferLimit),
  );
  let cutoffTail: Promise<void> | undefined;
  let pushSequence = 0;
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

  function blockBufferLimit(): void {
    blockStream({
      rule_code: "webhook_buffer_limit",
      http_status: 503,
      safe_message: "Stream moderation buffer limit exceeded",
      charge_policy: "PLATFORM_ABSORB",
      outcome_kind: "host_capacity",
    });
  }

  async function runStep(
    step: ResolvedStep,
    hook: PluginHook,
    text: string,
    isFinal: boolean,
  ): Promise<string | null> {
    if (blockedState) return null;
    const { decision, latencyUs } = await invokeSingle(
      step,
      {
        hook,
        request_id: meta.request_id,
        billing_account_id: meta.billing_account_id,
        model: meta.model,
        operation: meta.operation,
        text,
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
        ...pluginAuditEntry(step, hook, decision, outcomeKind, failOpen, latencyUs),
        executions: 1,
      };
      auditByAction.set(auditKey, entry);
      audit.push(entry);
    }
    if (decision.action === "TRANSFORM") {
      positionPreserving &&= decision.text.length === text.length;
      return decision.text;
    }
    if (decision.action === "BLOCK") {
      blockStream({
        rule_code: decision.rule_code,
        http_status: decision.http_status ?? 400,
        safe_message: decision.safe_message ?? "Content blocked",
        charge_policy: outcomeKind === "content_decision" ? step.chargePolicy : "PLATFORM_ABSORB",
        outcome_kind: outcomeKind,
      });
      return null;
    }
    return text;
  }

  async function runStepList(
    stepList: ResolvedStep[],
    requestedHook: PluginHook,
    text: string,
    isFinal: boolean,
    unreviewedWasmTail = false,
  ): Promise<string | null> {
    let current = text;
    let needsChunkReview = unreviewedWasmTail;
    let transformed = false;
    for (const step of stepList) {
      if (blockedState) return null;
      let hook = requestedHook;
      const hooks = (step.plugin.manifest as Partial<WasmPluginManifest>).hooks;
      const wasm = step.plugin.kind === "WASM";
      const declared = Array.isArray(hooks) && (wasm || hooks.length > 0);
      if (hook === "on_stream_end" && declared && !hooks.includes(hook)) {
        if ((wasm && !needsChunkReview) || !hooks.includes("on_stream_chunk")) continue;
        hook = "on_stream_chunk";
      }
      const limit = step.plugin.webhook_config?.max_buffer_bytes ?? DEFAULT_WEBHOOK_BUFFER_BYTES;
      let reviewed: string | null;
      if (
        transformed &&
        !wasm &&
        current.length * 3 >= limit &&
        Buffer.byteLength(current) > limit
      ) {
        if (declared && !hooks.includes("on_stream_chunk")) {
          blockBufferLimit();
          return null;
        }
        const windows = await reviewFullWindows(current, limit, (window) =>
          runStep(step, "on_stream_chunk", window, false),
        );
        const tail = await runStep(step, hook, windows.remainder, isFinal);
        reviewed = tail === null ? null : windows.emit + tail;
      } else {
        reviewed = await runStep(step, hook, current, isFinal);
      }
      if (reviewed === null) return null;
      if (reviewed !== current) {
        transformed = true;
        if (requestedHook === "on_stream_end") needsChunkReview = true;
      }
      current = reviewed;
    }
    return current;
  }

  async function enqueueCutoff(stage: StreamStage, pushId: number): Promise<void> {
    if (stage.pending && stage.scheduledInPush !== pushId) await stage.pending;
    if (blockedState) return;
    const buffer = stage.buffer;
    stage.buffer = "";
    stage.lastFlush = performance.now();
    stage.scheduledInPush = pushId;
    const review = async () => {
      if (buffer.length * 3 >= stage.bufferLimit && Buffer.byteLength(buffer) > stage.bufferLimit) {
        const windows = await reviewFullWindows(buffer, stage.bufferLimit, async (window) => {
          const decision = await runStepList(stage.steps, "on_stream_chunk", window, false);
          return decision === null ? null : "";
        });
        await runStepList(stage.steps, "on_stream_chunk", windows.remainder, false);
      } else {
        await runStepList(stage.steps, "on_stream_chunk", buffer, false);
      }
    };
    cutoffTail = cutoffTail ? cutoffTail.then(review) : review();
    stage.pending = cutoffTail;
    void cutoffTail.catch(() => undefined);
  }

  async function enqueueCutoffInOrder(
    stage: StreamStage,
    index: number,
    pushId: number,
  ): Promise<void> {
    for (let before = 0; before < index && !blockedState; before++) {
      const earlier = stages[before]!;
      if (earlier.mode === "STREAM_AND_CUTOFF" && earlier.chunk && earlier.buffer) {
        await enqueueCutoff(earlier, pushId);
      }
    }
    await enqueueCutoff(stage, pushId);
  }

  async function reviewFullWindows(
    text: string,
    limit: number,
    review: (window: string) => Promise<string | null>,
    overlap = 0,
    carry = "",
  ): Promise<{ emit: string; carry: string; remainder: string }> {
    let emit = "";
    let start = 0;
    while (!blockedState) {
      const end = splitChunkForMaxBytes(text, start, limit - Buffer.byteLength(carry));
      if (end >= text.length) return { emit, carry, remainder: text.slice(start) };
      const decision = await review(carry + text.slice(start, end));
      if (decision === null) break;
      const { head, tail } = sliceTailForMaxBytes(decision, overlap);
      emit += head;
      carry = tail;
      start = end;
    }
    return { emit: "", carry: "", remainder: "" };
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
    preservesTextPositions(): boolean {
      return positionPreserving;
    },
    isBlocked(): boolean {
      return blockedState !== undefined;
    },

    async cancelPending(): Promise<void> {
      if (!cutoffTail) return;
      cutoffAbort?.abort(new Error("Stream moderation cancelled"));
      await cutoffTail.catch(() => undefined);
    },

    async push(text: string): Promise<{ emit: string; blocked: boolean }> {
      if (invalidOverlap) blockBufferLimit();
      const pushId = ++pushSequence;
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
            let buffer = stage.buffer + text;
            const flushBytes = hold || !stage.chunk ? stage.bufferLimit : cutoffWindowBytes;
            let bytes =
              (stage.carry.length + buffer.length) * 3 < flushBytes
                ? 0
                : Buffer.byteLength(stage.carry) + Buffer.byteLength(buffer);
            let approved = "";
            if (bytes > stage.bufferLimit) {
              if (!stage.chunk) {
                blockBufferLimit();
                break;
              }
              if (!hold) {
                let start = 0;
                for (;;) {
                  const end = splitChunkForMaxBytes(buffer, start, stage.bufferLimit);
                  if (end === buffer.length) break;
                  start = end;
                }
                const remainder = buffer.slice(start);
                const lastWindowFull = Buffer.byteLength(remainder) === stage.bufferLimit;
                stage.buffer = lastWindowFull ? buffer : buffer.slice(0, start);
                await enqueueCutoffInOrder(stage, index, pushId);
                if (blockedState) break;
                buffer = lastWindowFull ? "" : remainder;
              } else {
                stage.buffer = "";
                const windows = await reviewFullWindows(
                  buffer,
                  stage.bufferLimit,
                  (window) => runStepList(stage.steps, "on_stream_chunk", window, false),
                  stage.lookahead,
                  stage.carry,
                );
                if (blockedState) break;
                buffer = windows.remainder;
                stage.carry = windows.carry;
                approved = windows.emit;
                stage.lastFlush = performance.now();
              }
              bytes = Buffer.byteLength(stage.carry) + Buffer.byteLength(buffer);
            }
            stage.buffer = buffer;
            const now = performance.now();
            const shouldFlush =
              stage.chunk &&
              buffer.length > 0 &&
              (buffer.length >= (hold ? stage.windowChars : cutoffWindowChars) ||
                bytes >= flushBytes ||
                now - stage.lastFlush >= (hold ? stage.windowMs : cutoffWindowMs) ||
                /[.!?\n。！？]$/.test(buffer));
            if (shouldFlush) {
              if (hold) {
                stage.buffer = "";
                stage.lastFlush = now;
                const reviewed = await runStepList(
                  stage.steps,
                  "on_stream_chunk",
                  stage.carry + buffer,
                  false,
                );
                const { head, tail } = sliceTailForMaxBytes(reviewed ?? "", stage.lookahead);
                stage.carry = tail;
                text = approved + head;
              } else {
                await enqueueCutoffInOrder(stage, index, pushId);
              }
            } else if (hold) {
              text = approved;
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
      if (invalidOverlap) blockBufferLimit();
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
        let batch = stage.buffer + text;
        let carry = stage.carry;
        stage.buffer = "";
        stage.carry = "";
        let approved = "";
        if (
          stage.mode !== "WASM" &&
          (carry.length + batch.length) * 3 >= stage.bufferLimit &&
          Buffer.byteLength(carry) + Buffer.byteLength(batch) > stage.bufferLimit
        ) {
          if (!stage.chunk) {
            blockBufferLimit();
            break;
          }
          const windows = await reviewFullWindows(
            batch,
            stage.bufferLimit,
            (window) => runStepList(stage.steps, "on_stream_chunk", window, false),
            stage.lookahead,
            carry,
          );
          if (blockedState) break;
          batch = windows.remainder;
          carry = windows.carry;
          approved = windows.emit;
        }
        if (
          !batch &&
          (stage.mode !== "WASM" ||
            !stage.steps.some(({ plugin }) => {
              const hooks = (plugin.manifest as Partial<WasmPluginManifest>).hooks;
              return !hooks || hooks.includes("on_stream_end");
            }))
        ) {
          text = carry;
          continue;
        }
        if (stage.mode === "HOLD_UNTIL_APPROVED" && stage.lookahead > 0 && stage.end) {
          const step = stage.steps[0]!;
          const checked = await runStep(step, "on_stream_chunk", carry + batch, false);
          if (checked === null) break;
          const { head, tail } = sliceTailForMaxBytes(checked, stage.bufferLimit);
          const finalized = await runStep(step, "on_stream_end", tail, true);
          if (finalized === null) break;
          text = approved + head + finalized;
          continue;
        }
        const processed = await runStepList(
          stage.steps,
          stage.end ? "on_stream_end" : "on_stream_chunk",
          carry + batch,
          true,
          text.length > 0,
        );
        if (stage.mode !== "STREAM_AND_CUTOFF") text = approved + (processed ?? "");
      }
      return result(text);
    },
  };
}
