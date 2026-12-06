import { expect, test } from "bun:test";
import type { ProviderRetryKind } from "@gateway/ai";
import { invokeInference } from "./proxy-response-harness.ts";
import { chat, jsonFrames, options, sourceFrames } from "./conversation-moderation-fixture.ts";

const paths = ["translated", "wasm"] as const;

function midStreamRejection(
  path: (typeof paths)[number],
  kind: ProviderRetryKind,
  circuitFailures?: number,
) {
  const upstream = sourceFrames([
    chat({ content: "prefix" }),
    { vendor_code: "rejected", vendor_message: "rejected by vendor", retry_after: 30 },
  ]);
  return invokeInference(upstream, {
    ...options,
    ...(circuitFailures === undefined ? {} : { circuitFailures }),
    ...(path === "translated"
      ? {
          overrides: {
            error_rules: [
              {
                path: "vendor_code",
                equals: "rejected",
                retry_kind: kind,
                message_path: "vendor_message",
                retry_after_path: "retry_after",
              },
            ],
          },
        }
      : {
          wasmStreamEvent: (data: string) =>
            data.includes("rejected")
              ? { retry_kind: kind, error_message: "rejected by vendor", retry_after_ms: 30_000 }
              : { chunks: [chat({ content: "prefix" })] },
        }),
  });
}

function clientError(wire: string) {
  const frames = jsonFrames(wire).filter((frame) => frame.error);
  expect(frames, wire).toHaveLength(1);
  return frames[0].error as { type: string; code: string; message: string };
}

test.each(paths)(
  "symptom: a client_error matched mid-stream on the %s path reported 502 and tripped the circuit",
  async (path) => {
    const result = await midStreamRejection(path, "client_error", 1);
    expect(result.wire).toContain("prefix");
    expect(clientError(result.wire)).toMatchObject({
      type: "invalid_request_error",
      code: "upstream_stream_error",
      message: "rejected by vendor",
    });
    expect(result.channelAvailable).toBe(true);
  },
);

test.each(paths)(
  "symptom: a rate_limit matched mid-stream on the %s path counted as a failure instead of cooling down",
  async (path) => {
    const result = await midStreamRejection(path, "rate_limit");
    expect(clientError(result.wire)).toMatchObject({
      type: "rate_limit_error",
      code: "upstream_stream_error",
    });
    expect(result.channelAvailable).toBe(false);
  },
);

test.each(paths)(
  "a retryable error matched mid-stream on the %s path reports 502 and trips the circuit",
  async (path) => {
    const result = await midStreamRejection(path, "retryable", 1);
    expect(clientError(result.wire)).toMatchObject({
      type: "server_error",
      code: "upstream_stream_error",
    });
    expect(result.channelAvailable).toBe(false);
  },
);
