import { GatewayError } from "@gateway/contracts";
import type { StreamFraming } from "@gateway/ledger";
import { SSEParser, type SSEEvent } from "@gateway/protocol";

const decoder = new TextDecoder();

class BedrockEventStreamDecoder {
  private buffer = new Uint8Array(0);

  get incomplete(): boolean {
    return this.buffer.length > 0;
  }

  feed(chunk: Uint8Array): SSEEvent[] {
    if (chunk.length === 0) return [];
    const merged = new Uint8Array(this.buffer.length + chunk.length);
    merged.set(this.buffer, 0);
    merged.set(chunk, this.buffer.length);
    let offset = 0;
    const events: SSEEvent[] = [];

    while (merged.length - offset >= 16) {
      const view = new DataView(merged.buffer, merged.byteOffset + offset, merged.length - offset);
      const totalLen = view.getUint32(0, false);
      const headersLen = view.getUint32(4, false);
      if (totalLen < 16 || totalLen > 4 * 1024 * 1024) {
        throw new GatewayError(502, "invalid_upstream", "Invalid Bedrock event stream frame");
      }
      if (merged.length - offset < totalLen) break;
      const payloadStart = offset + 12 + headersLen;
      const payloadEnd = offset + totalLen - 4;
      const payloadBytes = merged.subarray(payloadStart, payloadEnd);
      offset += totalLen;
      try {
        const wrapper = JSON.parse(decoder.decode(payloadBytes)) as { bytes?: string };
        if (typeof wrapper.bytes === "string") {
          const decoded = Buffer.from(wrapper.bytes, "base64").toString("utf8");
          const parsed = JSON.parse(decoded) as { type?: string };
          const eventType = typeof parsed.type === "string" ? parsed.type : "message";
          if (/[\r\n\0]/.test(eventType)) {
            throw new Error("Invalid Bedrock event name");
          }
          events.push({
            event: eventType,
            data: decoded,
            id: "",
            wire: `event: ${eventType}\ndata: ${decoded.replace(/\r\n?|\n/g, "\ndata: ")}\n\n`,
          });
        }
      } catch {
        throw new GatewayError(502, "invalid_upstream", "Malformed Bedrock event payload");
      }
    }

    this.buffer = merged.slice(offset);
    return events;
  }
}

type StreamDecoder = {
  readonly incomplete: boolean;
  feed(chunk: Uint8Array, final?: boolean): SSEEvent[];
};

export type ProviderStreamFraming = {
  readonly accept: string;
  readonly binary: boolean;
  createDecoder(): StreamDecoder;
};

const streamFramings: Record<StreamFraming, ProviderStreamFraming> = {
  sse: {
    accept: "text/event-stream",
    binary: false,
    createDecoder: () => new SSEParser(),
  },
  bedrock_eventstream: {
    accept: "application/vnd.amazon.eventstream",
    binary: true,
    createDecoder: () => new BedrockEventStreamDecoder(),
  },
};

export function getProviderStreamFraming(framing: StreamFraming = "sse"): ProviderStreamFraming {
  return streamFramings[framing];
}
