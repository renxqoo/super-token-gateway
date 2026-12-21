import { describe, expect, test } from "bun:test";
import { estimateMessagesTokens, estimateTextTokens, estimateTextUpperBound } from "../index.ts";

describe("pure-TS conservative token estimator", () => {
  test("estimates empty, ASCII prose, CJK, and multi-byte emoji conservatively", () => {
    expect(estimateTextTokens("")).toBe(0);
    expect(estimateTextUpperBound("")).toEqual({
      tokens: 0,
      utf8Bytes: 0,
      asciiChars: 0,
      cjkChars: 0,
      multibyteChars: 0,
    });

    const english = estimateTextUpperBound("The quick brown fox jumps over the lazy dog");
    expect(english.asciiChars).toBe(43);
    expect(english.cjkChars).toBe(0);
    expect(english.tokens).toBeGreaterThanOrEqual(14);

    const chinese = estimateTextUpperBound("你好世界测试计费准确性");
    expect(chinese.cjkChars).toBe(11);
    expect(chinese.utf8Bytes).toBe(33);
    expect(chinese.tokens).toBe(17);

    const emoji = estimateTextUpperBound("😀😀😀😀");
    expect(emoji.multibyteChars).toBe(4);
    expect(emoji.utf8Bytes).toBe(16);
    expect(emoji.tokens).toBe(10);
  });

  test("accounts for message framing overhead and multimodal image parts", () => {
    expect(estimateMessagesTokens([])).toBe(0);
    const total = estimateMessagesTokens([
      { role: "system", content: "You are a helpful assistant." },
      {
        role: "user",
        content: [
          { type: "text", text: "Describe this image" },
          { type: "image_url", image_url: { url: "https://example.com/a.png" } },
        ],
      },
    ]);
    expect(total).toBeGreaterThan(270);
  });
});
