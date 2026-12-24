import { SSEParser, type SSEEvent } from "./sse.ts";

const utf8Encoder = new TextEncoder();
const EMPTY_BYTES = new Uint8Array(0);
const EMPTY_ARRAY_BYTES = utf8Encoder.encode("[]");
const CLOSE_ARRAY_BYTES = utf8Encoder.encode("\n]");

function createJsonArrayFramer() {
  const parser = new SSEParser();
  let started = false;

  const formatEvents = (events: readonly SSEEvent[]): Uint8Array[] => {
    const out: Uint8Array[] = [];
    for (let i = 0; i < events.length; i++) {
      const trimmed = events[i]!.data.trim();
      if (!trimmed || trimmed === "[DONE]") continue;
      const prefix = !started ? "[\n" : ",\n";
      started = true;
      out.push(utf8Encoder.encode(`${prefix}${trimmed}`));
    }
    return out;
  };

  return {
    push(chunk: Uint8Array): Uint8Array[] {
      const { events } = parser.read(chunk, false);
      return formatEvents(events);
    },
    finish(): Uint8Array[] {
      const { events } = parser.read(EMPTY_BYTES, true);
      const out = formatEvents(events);
      if (!started) {
        started = true;
        out.push(EMPTY_ARRAY_BYTES);
      } else {
        out.push(CLOSE_ARRAY_BYTES);
      }
      return out;
    },
  };
}

export function createGeminiJsonArrayStreamTransform(): TransformStream<Uint8Array, Uint8Array> {
  const framer = createJsonArrayFramer();
  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      for (const out of framer.push(chunk)) {
        controller.enqueue(out);
      }
    },
    flush(controller) {
      for (const out of framer.finish()) {
        controller.enqueue(out);
      }
    },
  });
}

export function encodeGeminiJsonArrayStream(chunks: readonly Uint8Array[]): Uint8Array {
  const framer = createJsonArrayFramer();
  const out: Uint8Array[] = [];
  for (let i = 0; i < chunks.length; i++) {
    for (const part of framer.push(chunks[i]!)) {
      out.push(part);
    }
  }
  for (const tail of framer.finish()) {
    out.push(tail);
  }
  let total = 0;
  for (let i = 0; i < out.length; i++) total += out[i]!.byteLength;
  const merged = new Uint8Array(total);
  let offset = 0;
  for (let i = 0; i < out.length; i++) {
    merged.set(out[i]!, offset);
    offset += out[i]!.byteLength;
  }
  return merged;
}
