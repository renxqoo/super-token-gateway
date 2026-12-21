import { expect, test } from "bun:test";
import type { Operation } from "../values/vocabulary.ts";
import { mergeAdapterOverrides } from "../provider/declarative.ts";
import {
  type DeclarativeProviderConfig,
  createProviderRelayStream,
  type SSEEvent,
  UpstreamStreamError,
} from "../index.ts";
import { type ErrorMatchRule } from "../provider/config.ts";

const passthrough: DeclarativeProviderConfig = {
  base_dialect: "passthrough",
  usage_dialect: "openai",
  auth: { scheme: "none" },
  endpoints: { default: { path: "/v1/chat/completions" } },
};

function relay(operation: Operation, errorRules: ErrorMatchRule[] = []) {
  return createProviderRelayStream(
    operation,
    "openai",
    mergeAdapterOverrides(passthrough, { error_rules: errorRules }),
    200,
  );
}

const sse = (data: string): SSEEvent => ({
  event: "message",
  data,
  id: "",
  wire: `data: ${data}\n\n`,
});
const frame = (body: Record<string, unknown>) => sse(JSON.stringify(body));
const done = sse("[DONE]");

test("a Completions relay forwards text and holds every frame from the finish choice onward", () => {
  const stream = relay("completions");
  expect(stream.observe(frame({ choices: [{ index: 0, text: "a" }] })).hold).toBe(false);
  expect(
    stream.observe(frame({ choices: [{ index: 0, text: "", finish_reason: "stop" }] })).hold,
  ).toBe(true);
  expect(stream.observe(done).hold).toBe(true);
  expect(stream.outputStats).toEqual({ asciiChars: 1, nonAsciiChars: 0, chunks: 1 });
  expect(() => stream.assertComplete(false)).not.toThrow();
});

test("a relay rejects data after its DONE sentinel", () => {
  const stream = relay("completions");
  stream.observe(done);
  expect(() => stream.observe(frame({ choices: [{ index: 0, text: "late" }] }))).toThrow(
    expect.objectContaining({ status: 502, code: "unexpected_trailing_event" }),
  );
});

test("a relay that ends before its terminal event cannot complete", () => {
  const stream = relay("completions");
  stream.observe(frame({ choices: [{ index: 0, text: "a" }] }));
  expect(() => stream.assertComplete(false)).toThrow(
    expect.objectContaining({ code: "stream_interrupted" }),
  );
});

test("a frame matching an error rule fails with the rule's classification and keeps the frame", () => {
  const stream = relay("completions", [
    { path: "vendor_code", equals: "rejected", retry_kind: "client_error" },
  ]);
  const rejected = { vendor_code: "rejected" };
  let thrown: unknown;
  try {
    stream.observe(frame(rejected));
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(UpstreamStreamError);
  expect(thrown).toMatchObject({ status: 400, code: "upstream_stream_error" });
  expect((thrown as UpstreamStreamError).provider.retry_kind).toBe("client_error");
  expect(stream.failedFrame).toEqual(rejected);
});

test("an upstream error object without a matching rule fails as a 502 stream error", () => {
  const stream = relay("completions");
  const failed = { error: { message: "overloaded" } };
  expect(() => stream.observe(frame(failed))).toThrow(
    expect.objectContaining({ status: 502, code: "upstream_stream_error" }),
  );
  expect(stream.failedFrame).toEqual(failed);
});
