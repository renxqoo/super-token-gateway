import { createCitationTitleRewrites, mapResponsesCitationTitles } from "./citation-moderation.ts";
import { GatewayError } from "@gateway/contracts";
import type { PluginPipelineEngine } from "@gateway/plugin-engine";
import {
  copyExact,
  encodeSSE,
  numberLiteral,
  parseProviderJson,
  SSEParser,
  type SSEEvent,
} from "@gateway/protocol";
import { createTerminalBuffer, STREAM_TERMINAL_BUFFER_BYTES } from "./stream-relay.ts";
import type { ReviewedFrame } from "./upstream-stream.ts";

const ORDERED_PASSTHROUGH_BYTES = 4 * 1024 * 1024;
const terminalKinds = new Set(["response.completed", "response.incomplete"]);
const toolInputDeltas = new Set([
  "response.function_call_arguments.delta",
  "response.custom_tool_call_input.delta",
  "response.code_interpreter_call_code.delta",
]);
const annotationAdded = "response.output_text.annotation.added";
const deferredKinds = new Set([
  "response.output_text.done",
  "response.refusal.done",
  "response.content_part.done",
  "response.output_item.done",
  ...terminalKinds,
]);

type ObjectValue = Record<string, unknown>;
type Session = ReturnType<PluginPipelineEngine["createStreamSession"]>;
type FinalResult = Awaited<ReturnType<Session["finalize"]>>;

function object(value: unknown): ObjectValue | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as ObjectValue)
    : undefined;
}

type ParsedFrame = { frame: SSEEvent; body: ObjectValue; kind: string };

function parseFrame(chunk: Uint8Array, maxBytes?: number): ParsedFrame | undefined {
  const frame = new SSEParser(maxBytes).feed(chunk, true)[0];
  if (!frame?.data || frame.data === "[DONE]") return undefined;
  const body = object(parseProviderJson(frame.data));
  return body ? { frame, body, kind: String(body.type ?? frame.event) } : undefined;
}

export function withoutTokenScores(value: ObjectValue): ObjectValue {
  if (Array.isArray(value.logprobs)) value.logprobs = [];
  return value;
}

function address(output: number, content: number, kind: string) {
  return `${output}/${content}/${kind}`;
}

function encodeFrame(parsed: ParsedFrame, body: ObjectValue): Uint8Array {
  const { event } = parsed.frame;
  return encodeSSE(body, event === "message" ? undefined : event);
}

export function appendNoticeMessage(response: ObjectValue, text: string, requestId: string) {
  const output = response.output === undefined ? [] : response.output;
  if (!Array.isArray(output)) {
    throw new GatewayError(502, "invalid_upstream", "Responses terminal output must be an array");
  }
  const occupied = new Set(output.map((item) => object(item)?.id));
  const prefix = `msg_${requestId.replaceAll("-", "")}`;
  let id = prefix;
  for (let suffix = 1; occupied.has(id); suffix++) id = `${prefix}_${suffix}`;
  const message = { id, type: "message", role: "assistant" };
  const part = { type: "output_text", text, annotations: [] };
  const item = { ...message, status: "completed", content: [part] };
  response.output = [...output, item];
  if (typeof response.output_text === "string") response.output_text += text;
  return { index: output.length, message, part, item };
}

function appendNotice(
  body: ObjectValue,
  text: string,
  requestId: string,
  sequence: number | undefined,
): Uint8Array[] {
  const response = object(body.response);
  if (!response) {
    throw new GatewayError(
      502,
      "invalid_upstream",
      "Responses terminal is missing its response object",
    );
  }
  const { index, message, part, item } = appendNoticeMessage(response, text, requestId);
  const outputIndex = { output_index: index };
  const partIndex = { ...outputIndex, content_index: 0, item_id: message.id };
  const emptyPart = { ...part, text: "" };

  const frames: [string, ObjectValue][] = [
    [
      "response.output_item.added",
      { ...outputIndex, item: { ...message, status: "in_progress", content: [] } },
    ],
    ["response.content_part.added", { ...partIndex, part: emptyPart }],
    ["response.output_text.delta", { ...partIndex, delta: text }],
    ["response.output_text.done", { ...partIndex, text }],
    ["response.content_part.done", { ...partIndex, part }],
    ["response.output_item.done", { ...outputIndex, item }],
  ];
  if (sequence !== undefined) {
    if (!Number.isSafeInteger(sequence + frames.length)) {
      throw new GatewayError(502, "invalid_upstream", "Invalid Responses terminal sequence");
    }
    body.sequence_number = sequence + frames.length;
  }
  return frames.map(([type, fields], index) =>
    encodeSSE(
      { type, ...fields, ...(sequence === undefined ? {} : { sequence_number: sequence + index }) },
      type,
    ),
  );
}

type Lane = {
  output: number;
  content: number;
  session: Session;
  item: ParsedFrame;
  text: string;
  source: string;
  trailing?: ParsedFrame;
};

function completesLane(parsed: ParsedFrame, lane: Lane): boolean {
  if (terminalKinds.has(parsed.kind)) return true;
  if (lane.output !== Number(parsed.body.output_index ?? 0)) return false;
  if (parsed.kind === "response.output_item.done") return true;
  return (
    lane.content === Number(parsed.body.content_index ?? 0) &&
    (parsed.kind === "response.content_part.done" ||
      parsed.kind ===
        (lane.item.kind === "response.refusal.delta"
          ? "response.refusal.done"
          : "response.output_text.done"))
  );
}

export function createResponsesModeration(openSession: () => Session, requestId: string) {
  const lanes = new Map<string, Lane>();
  const pendingBytes = { completion: 0, approved: 0, passthrough: 0 };
  type PendingKind = keyof typeof pendingBytes;
  const pending: { chunk: Uint8Array; kind: PendingKind }[] = [];
  const annotations = new Map<string, ParsedFrame[]>();
  const titleRewrites = createCitationTitleRewrites();
  let approvedChars = 0;
  let sourceChars = 0;
  let lastSequence = -1;
  let notice = "";
  const approved = (output: number, content: number, kind: string, complete: boolean) =>
    complete ? (lanes.get(address(output, content, kind))?.text ?? "") : "";

  function reserve(chunk: Uint8Array, kind: PendingKind): void {
    pendingBytes[kind] += chunk.byteLength;
    const limit = kind === "passthrough" ? ORDERED_PASSTHROUGH_BYTES : STREAM_TERMINAL_BUFFER_BYTES;
    if (pendingBytes[kind] > limit) {
      throw new GatewayError(
        502,
        "stream_interrupted",
        kind === "passthrough"
          ? "Upstream ordered Responses frames exceed limit"
          : "Upstream terminal frames exceed limit",
      );
    }
  }

  function hold(chunk: Uint8Array, kind: PendingKind): void {
    reserve(chunk, kind);
    pending.push({ chunk, kind });
  }

  function annotationAddress(parsed: ParsedFrame): string {
    return address(
      Number(parsed.body.output_index ?? 0),
      Number(parsed.body.content_index ?? 0),
      "response.output_text.delta",
    );
  }

  function deferAnnotation(parsed: ParsedFrame): void {
    const key = annotationAddress(parsed);
    const events = annotations.get(key);
    if (events) events.push(parsed);
    else annotations.set(key, [parsed]);
  }

  function applyApprovedTitles(body: ObjectValue): ObjectValue {
    return titleRewrites.changed ? mapResponsesCitationTitles(body, titleRewrites.replace) : body;
  }

  function orderSequence(body: ObjectValue): number | undefined {
    const value = body.sequence_number;
    if (value === undefined) return undefined;
    if (
      typeof value !== "number" ||
      value < 0 ||
      !Number.isSafeInteger(value) ||
      numberLiteral(body, "sequence_number") !== undefined
    ) {
      throw new GatewayError(502, "invalid_upstream", "Invalid Responses sequence");
    }
    const sequence = Math.max(value, lastSequence + 1);
    if (!Number.isSafeInteger(sequence)) {
      throw new GatewayError(502, "invalid_upstream", "Responses sequence exceeds limit");
    }
    lastSequence = sequence;
    body.sequence_number = sequence;
    return sequence;
  }

  function encodeOrdered(parsed: ParsedFrame, body: ObjectValue): Uint8Array {
    orderSequence(body);
    return encodeFrame(parsed, body);
  }

  function approvedDelta(lane: Lane, text: string): ParsedFrame {
    approvedChars += text.length;
    if (approvedChars > 1024 * 1024) {
      throw new GatewayError(502, "stream_interrupted", "Moderated response exceeds text limit");
    }
    lane.text += text;
    const { body, kind } = lane.item;
    return {
      ...lane.item,
      body: withoutTokenScores(copyExact(body, { ...body, type: body.type ?? kind, delta: text })),
    };
  }

  function replacePart(part: unknown, output: number, content: number, complete: boolean): unknown {
    const value = object(part);
    if (!value) return part;
    if (typeof value.text === "string") {
      const text = approved(output, content, "response.output_text.delta", complete);
      return withoutTokenScores(
        copyExact(value, {
          ...value,
          text,
          ...((!complete || text !== value.text) && Array.isArray(value.annotations)
            ? { annotations: [] }
            : {}),
        }),
      );
    }
    if (typeof value.refusal === "string") {
      const refusal = approved(output, content, "response.refusal.delta", complete);
      return copyExact(value, { ...value, refusal });
    }
    return value;
  }

  function replaceItem(item: unknown, output: number, complete: boolean): unknown {
    const value = object(item);
    if (!value) return item;
    const result = copyExact(value, { ...value });
    if (Array.isArray(value.content)) {
      result.content = value.content.map((part, i) => replacePart(part, output, i, complete));
    }
    if (Array.isArray(value.summary)) {
      result.summary = value.summary.map((part) => replacePart(part, output, 0, false));
    }
    return result;
  }

  function rewriteBody(parsed: ParsedFrame, complete: boolean): ObjectValue {
    const { body, kind } = parsed;
    const safe = withoutTokenScores(copyExact(body, { ...body }));
    const output = Number(body.output_index ?? 0);
    const content = Number(body.content_index ?? 0);
    if (typeof body.text === "string") {
      safe.text =
        kind === "response.output_text.done"
          ? approved(output, content, "response.output_text.delta", complete)
          : "";
    }
    if (typeof body.delta === "string" && !toolInputDeltas.has(kind)) safe.delta = "";
    if (typeof body.refusal === "string") {
      safe.refusal = approved(output, content, "response.refusal.delta", complete);
    }
    if (body.part) safe.part = replacePart(body.part, output, content, complete);
    if (body.item) safe.item = replaceItem(body.item, output, complete);
    const response = object(body.response);
    if (response) {
      const safeResponse = copyExact(response, { ...response });
      if (typeof response.output_text === "string") {
        safeResponse.output_text = complete
          ? [...lanes.values()]
              .filter((lane) => lane.item.kind === "response.output_text.delta")
              .sort((a, b) => a.output - b.output || a.content - b.content)
              .map((lane) => lane.text)
              .join("")
          : "";
      }
      if (Array.isArray(response.output)) {
        safeResponse.output = response.output.map((item, i) => replaceItem(item, i, complete));
      }
      safe.response = safeResponse;
    }
    return safe;
  }

  function remainingTitleGrowth(): number {
    let bytes = 0;
    const measure = (parsed: ParsedFrame, body: ObjectValue, completion = true) => {
      mapResponsesCitationTitles(body, titleRewrites.collect);
      if (!completion || bytes >= STREAM_TERMINAL_BUFFER_BYTES) return;
      bytes += encodeFrame(parsed, body).byteLength;
      if (typeof body.sequence_number === "number") {
        bytes += Math.max(
          0,
          String(Number.MAX_SAFE_INTEGER).length - String(body.sequence_number).length,
        );
      }
    };
    const measureAnnotation = (parsed: ParsedFrame) => {
      const lane = lanes.get(annotationAddress(parsed));
      if (lane && lane.source === lane.text) measure(parsed, parsed.body);
    };
    for (const events of annotations.values()) for (const event of events) measureAnnotation(event);
    for (const { chunk, kind } of pending) {
      if (kind === "approved") continue;
      const parsed = parseFrame(chunk);
      if (!parsed) {
        if (kind === "completion") bytes += chunk.byteLength;
      } else if (parsed.kind === annotationAdded) measureAnnotation(parsed);
      else
        measure(parsed, rewriteBody(parsed, deferredKinds.has(parsed.kind)), kind === "completion");
    }
    return Math.max(0, STREAM_TERMINAL_BUFFER_BYTES - bytes);
  }

  return {
    async consume(
      chunk: Uint8Array,
      isTerminal: boolean,
    ): Promise<{ chars: number; blocked: boolean; output: ReviewedFrame[] }> {
      const parsed = parseFrame(chunk);
      if (parsed?.kind === annotationAdded) {
        reserve(chunk, "completion");
        deferAnnotation(parsed);
        return { chars: 0, blocked: false, output: [] };
      }
      const completion = isTerminal || (parsed !== undefined && deferredKinds.has(parsed.kind));
      const deferred = completion || pending.length > 0;
      if (
        !parsed ||
        (parsed.kind !== "response.output_text.delta" &&
          parsed.kind !== "response.refusal.delta") ||
        typeof parsed.body.delta !== "string"
      ) {
        if (deferred) {
          hold(chunk, completion ? "completion" : "passthrough");
          return { chars: 0, blocked: false, output: [] };
        }
        const rendered = parsed ? encodeOrdered(parsed, rewriteBody(parsed, false)) : chunk;
        return { chars: 0, blocked: false, output: [{ chunk: rendered, hasText: false }] };
      }
      const { body, kind } = parsed;
      const { delta } = parsed.body as { delta: string };
      const output = Number(body.output_index ?? 0);
      const content = Number(body.content_index ?? 0);
      const key = address(output, content, kind);
      let lane = lanes.get(key);
      if (!lane) {
        if (lanes.size >= 64) {
          throw new GatewayError(
            502,
            "stream_interrupted",
            "Moderated response exceeds part limit",
          );
        }
        lane = { output, content, session: openSession(), item: parsed, text: "", source: "" };
        lanes.set(key, lane);
      }
      sourceChars += delta.length;
      if (sourceChars > 1024 * 1024)
        throw new GatewayError(502, "stream_interrupted", "Moderated response exceeds text limit");
      lane.source += delta;
      lane.item = parsed;
      const decision = await lane.session.push(delta);
      if (decision.blocked || !decision.emit) {
        return { chars: delta.length, blocked: decision.blocked, output: [] };
      }
      const approved = approvedDelta(lane, decision.emit);
      if (deferred) {
        hold(encodeFrame(approved, approved.body), "approved");
        return { chars: delta.length, blocked: false, output: [] };
      }
      const rendered = encodeOrdered(approved, approved.body);
      return {
        chars: delta.length,
        blocked: false,
        output: [{ chunk: rendered, hasText: true }],
      };
    },
    isBlocked(): boolean {
      return [...lanes.values()].some((lane) => lane.session.isBlocked());
    },
    async cancelPending(): Promise<void> {
      await Promise.all([...lanes.values()].map((lane) => lane.session.cancelPending()));
    },
    holdTerminal(...chunks: Uint8Array[]): void {
      for (const chunk of chunks) hold(chunk, "completion");
    },
    async finalize(): Promise<FinalResult> {
      let decision: FinalResult | undefined;
      const audit: FinalResult["audit"] = [];
      for (const lane of lanes.values()) {
        const result = await lane.session.finalize();
        audit.push(...result.audit);
        if (!decision || (!decision.blocked && result.blocked)) decision = result;
        if (!result.blocked && result.emit) lane.trailing = approvedDelta(lane, result.emit);
      }
      if (!decision) {
        decision = await openSession().finalize();
        audit.push(...decision.audit);
        if (!decision.blocked) notice = decision.emit;
      }
      if (!decision.blocked) {
        const titles = new Set<string>();
        const collect = (title: string) => (titles.add(title), title);
        for (const events of annotations.values()) {
          for (const { body } of events) mapResponsesCitationTitles(body, collect);
        }
        for (const { chunk, kind } of pending) {
          if (kind === "approved") continue;
          const parsed = parseFrame(chunk);
          if (parsed) mapResponsesCitationTitles(parsed.body, collect);
        }
        let growthLimit: number | undefined;
        for (const title of titles) {
          const session = openSession();
          try {
            const { emit } = await session.push(title);
            const result = await session.finalize();
            audit.push(...result.audit);
            if (result.blocked) {
              decision = result;
              break;
            }
            const replacement = emit + result.emit;
            if (replacement !== title) {
              growthLimit ??= remainingTitleGrowth();
              titleRewrites.approve(title, replacement, growthLimit);
            }
          } finally {
            await session.cancelPending();
          }
        }
      }
      return { ...decision, audit, emit: "" };
    },
    prepareTerminal() {
      const result = createTerminalBuffer(
        2 * STREAM_TERMINAL_BUFFER_BYTES + ORDERED_PASSTHROUGH_BYTES,
      );
      let found = false;
      const flushLanes = (completion?: ParsedFrame) => {
        for (const [key, lane] of lanes) {
          if (completion && !completesLane(completion, lane)) continue;
          if (lane.trailing) {
            const frame = lane.trailing;
            result.push(encodeOrdered(frame, frame.body));
            delete lane.trailing;
          }
          const events = annotations.get(key);
          if (!events) continue;
          if (lane.source === lane.text) {
            for (const event of events)
              result.push(encodeOrdered(event, applyApprovedTitles(event.body)));
          }
          annotations.delete(key);
        }
      };
      for (const { chunk, kind } of pending) {
        const parsed = parseFrame(
          chunk,
          kind === "approved" ? STREAM_TERMINAL_BUFFER_BYTES : undefined,
        );
        if (!parsed) {
          result.push(chunk);
          continue;
        }
        if (parsed.kind === annotationAdded) {
          deferAnnotation(parsed);
          continue;
        }
        const completes = deferredKinds.has(parsed.kind);
        if (completes) flushLanes(parsed);
        const safe =
          kind === "approved" ? parsed.body : applyApprovedTitles(rewriteBody(parsed, completes));
        if (terminalKinds.has(parsed.kind)) {
          if (found) {
            throw new GatewayError(
              502,
              "invalid_upstream",
              "Responses stream has duplicate terminal events",
            );
          }
          found = true;
          if (notice) {
            const sequence = orderSequence(safe);
            const frames = appendNotice(safe, notice, requestId, sequence);
            result.push(...frames, encodeFrame(parsed, safe));
            if (sequence !== undefined) lastSequence = sequence + frames.length;
            continue;
          }
        }
        result.push(encodeOrdered(parsed, safe));
      }
      if (notice && !found) {
        throw new GatewayError(
          502,
          "invalid_upstream",
          "Responses stream has no terminal event for moderated output",
        );
      }
      flushLanes();
      return result;
    },
  };
}
