import { expect, test } from "bun:test";
import { encodeSSE } from "@gateway/ai";
import { createRequestTrace } from "../first-text-trace.ts";

const toolBlock = (index: number) =>
  encodeSSE(
    {
      type: "content_block_start",
      index,
      content_block: { type: "tool_use", id: `call_${index}`, name: "lookup", input: {} },
    },
    "content_block_start",
  );

const textDelta = encodeSSE(
  {
    type: "content_block_delta",
    index: 3,
    delta: { type: "text_delta", text: "first visible text" },
  },
  "content_block_delta",
);

test.each([1, 2, 5])(
  "property: request trace records first text only at the text delta after %i tool blocks",
  (count) => {
    let firstText = 0;
    const trace = createRequestTrace(performance.now(), "messages", 0, () => firstText++);
    for (let index = 0; index < count; index++) {
      expect(trace.observeEnqueued(toolBlock(index))).toBe(false);
    }
    expect(trace.measurement.enqueued).toBeUndefined();
    expect(trace.observeEnqueued(textDelta)).toBe(true);
    expect(trace.measurement.enqueued).toBeNumber();
    expect(firstText).toBe(1);
  },
);

test("property: an explicit first-text mark is recorded once and ignores later marks", () => {
  let firstText = 0;
  const trace = createRequestTrace(performance.now(), "messages", 0, () => firstText++);
  trace.markFirstTextEnqueued();
  const recorded = trace.measurement.enqueued;
  trace.markFirstTextEnqueued();
  expect(recorded).toBeNumber();
  expect(trace.measurement.enqueued).toBe(recorded);
  expect(firstText).toBe(1);
});
