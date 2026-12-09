import { expect, test } from "bun:test";
import { nestChatPath } from "../conversation-text.ts";
import { extractResponseText, replaceResponseText } from "../review-response.ts";
import { createStreamTextReview } from "../review-stream.ts";

const pathCases: readonly [readonly string[]][] = [
  [["thought"]],
  [["trace", "thought"]],
  [["meta", "trace", "thought"]],
  [["a", "b", "c", "thought"]],
];

test.each(pathCases)(
  "symptom: native Chat unary moderation bypassed multi-segment reasoning_field %j",
  (path) => {
    const body = {
      id: "chatcmpl-nested",
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content: "Public hello",
            ...nestChatPath(path, "Secret alice@example.test"),
          },
          finish_reason: "stop",
        },
      ],
    };
    const source = extractResponseText(body, "chat", path);
    expect(source).toContain("alice@example.test");
    expect(source).toContain("Public hello");

    const approved = source.replaceAll("alice@example.test", "[REDACTED]");
    const updated = replaceResponseText(body, "chat", source, approved, "req-nested", path);
    const msg = (updated.choices as Record<string, unknown>[])[0]!.message as Record<
      string,
      unknown
    >;
    let cursor: unknown = msg;
    for (const key of path) {
      cursor = (cursor as Record<string, unknown>)[key];
    }
    expect(cursor).toBe("Secret [REDACTED]");
    expect(msg.content).toBe("Public hello");
  },
);

test.each(pathCases)(
  "symptom: native Chat stream moderation bypassed multi-segment reasoning_field %j and dropped sibling fields",
  async (path) => {
    const seen: string[] = [];
    const buildDelta = (value: string) => {
      if (path.length === 1) return { [path[0]!]: value, step: 7 };
      const nested = nestChatPath(path.slice(1), value);
      return { [path[0]!]: { ...nested, step: 7 } };
    };
    const stream = createStreamTextReview(
      "chat",
      () => ({
        async push(text: string) {
          seen.push(text);
          return { blocked: false, emit: text.replaceAll("alice@example.test", "[REDACTED]") };
        },
        async finalize() {
          return { blocked: false, emit: "", audit: [] };
        },
        isBlocked: () => false,
        cancelPending: async () => {},
        preservesTextPositions: () => false,
      }),
      { requestId: "req-stream-nested", model: "m1", reasoningPath: path },
    );

    const frame = {
      id: "chatcmpl-stream-nested",
      choices: [{ index: 0, delta: buildDelta("PII alice@example.test"), finish_reason: null }],
    };
    const done = {
      id: "chatcmpl-stream-nested",
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
    };
    const enc = new TextEncoder();
    const r1 = await stream.consume(enc.encode(`data: ${JSON.stringify(frame)}\n\n`), false);
    const r2 = await stream.consume(enc.encode(`data: ${JSON.stringify(done)}\n\n`), true);
    await stream.finalize();

    const wire = new TextDecoder().decode(
      Buffer.concat([...r1.output, ...r2.output].map((entry) => entry.chunk)),
    );
    expect(seen.join("")).toBe("PII alice@example.test");
    expect(wire).not.toContain("alice@example.test");
    expect(wire).toContain("PII [REDACTED]");
    expect(wire).toContain('"step":7');
  },
);

test.each(pathCases)(
  "property: blocked multi-segment reasoning_field %j emits zero unapproved reasoning bytes in stream",
  async (path) => {
    const stream = createStreamTextReview(
      "chat",
      () => ({
        async push() {
          return { blocked: true, emit: "" };
        },
        async finalize() {
          return { blocked: true, emit: "", audit: [] };
        },
        isBlocked: () => true,
        cancelPending: async () => {},
        preservesTextPositions: () => false,
      }),
      { requestId: "req-stream-block", model: "m1", reasoningPath: path },
    );
    const frame = {
      id: "chatcmpl-block",
      choices: [{ index: 0, delta: nestChatPath(path, "TOP_SECRET_TOKEN"), finish_reason: null }],
    };
    const res = await stream.consume(
      new TextEncoder().encode(`data: ${JSON.stringify(frame)}\n\n`),
      false,
    );
    expect(res.blocked).toBe(true);
    const wire = new TextDecoder().decode(Buffer.concat(res.output.map((entry) => entry.chunk)));
    expect(wire).not.toContain("TOP_SECRET_TOKEN");
  },
);
