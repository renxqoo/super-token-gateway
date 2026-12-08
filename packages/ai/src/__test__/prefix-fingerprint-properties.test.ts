import { expect, test } from "bun:test";
import { extractConversationPrefixSignal } from "../protocol/prefix-fingerprint.ts";

test("symptom: cache_control and extendedCacheTtl in middle content parts beyond text budget are skipped", () => {
  const longText = "A".repeat(12_000);
  for (const ttl of ["5m", "1h", "24h"] as const) {
    const signal = extractConversationPrefixSignal(
      "messages",
      {
        system: [
          { type: "text", text: longText },
          { type: "text", text: "middle anchor", cache_control: { type: "ephemeral", ttl } },
          { type: "text", text: "tail text" },
        ],
        messages: [{ role: "user", content: "hello" }],
      },
      12_100,
    );
    expect(signal.hasExplicitCacheControl).toBe(true);
    expect(signal.extendedCacheTtl).toBe(ttl !== "5m");
  }
});

test("symptom: cache_control on system or developer messages after first user turn is skipped", () => {
  for (const role of ["system", "developer"] as const) {
    const chatSignal = extractConversationPrefixSignal(
      "chat",
      {
        messages: [
          { role: "user", content: "first prompt" },
          {
            role,
            content: [
              {
                type: "text",
                text: "injected policy",
                cache_control: { type: "ephemeral", ttl: "1h" },
              },
            ],
          },
        ],
      },
      200,
    );
    expect(chatSignal.hasExplicitCacheControl, `chat ${role}`).toBe(true);
    expect(chatSignal.extendedCacheTtl, `chat ${role}`).toBe(true);

    const responsesSignal = extractConversationPrefixSignal(
      "responses",
      {
        input: [
          { role: "user", content: "first prompt" },
          {
            role,
            content: [
              {
                type: "input_text",
                text: "injected policy",
                cache_control: { type: "ephemeral", ttl: "1h" },
              },
            ],
          },
        ],
      },
      200,
    );
    expect(responsesSignal.hasExplicitCacheControl, `responses ${role}`).toBe(true);
    expect(responsesSignal.extendedCacheTtl, `responses ${role}`).toBe(true);
  }
});

test("property: multi-turn prefix fingerprint stays stable and detects cache markers at any position across dialects", () => {
  let seed = 20261210;
  const rng = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
  const ops = ["chat", "messages", "responses", "gemini"] as const;
  const ttls = [undefined, "5m", "1h", "24h"] as const;
  for (let i = 0; i < 80; i++) {
    const op = ops[i % ops.length]!;
    const ttl = ttls[Math.floor(rng() * ttls.length)];
    const hasMarker = ttl !== undefined;
    const partCount = 3 + Math.floor(rng() * 5);
    const markerIdx = Math.floor(rng() * partCount);
    const parts = Array.from({ length: partCount }, (_, idx) => ({
      type: "text",
      text: idx === 0 ? "S".repeat(10_000) : `part-${i}-${idx}`,
      ...(hasMarker && idx === markerIdx ? { cache_control: { type: "ephemeral", ttl } } : {}),
    }));
    const firstTurnText = `user-turn-${i}-` + "U".repeat(3_500);
    const bodyBase: Record<string, unknown> =
      op === "chat"
        ? {
            messages: [
              { role: "system", content: parts },
              { role: "user", content: firstTurnText },
            ],
          }
        : op === "messages"
          ? {
              system: parts,
              messages: [{ role: "user", content: firstTurnText }],
            }
          : op === "responses"
            ? {
                input: [
                  { role: "system", content: parts },
                  { role: "user", content: firstTurnText },
                ],
              }
            : {
                systemInstruction: { parts },
                contents: [{ role: "user", parts: [{ text: firstTurnText }] }],
              };

    const s1 = extractConversationPrefixSignal(op, bodyBase, 14_000);
    expect(s1.hasExplicitCacheControl, `i=${i} op=${op}`).toBe(hasMarker);
    expect(s1.extendedCacheTtl, `i=${i} op=${op} ttl=${ttl}`).toBe(ttl === "1h" || ttl === "24h");
    expect(s1.fingerprintSource).toBeDefined();

    const bodyTurn2: Record<string, unknown> =
      op === "chat"
        ? {
            messages: [
              ...(bodyBase.messages as unknown[]),
              { role: "assistant", content: "reply" },
              { role: "user", content: "follow up" },
            ],
          }
        : op === "messages"
          ? {
              ...bodyBase,
              messages: [
                ...(bodyBase.messages as unknown[]),
                { role: "assistant", content: "reply" },
                { role: "user", content: "follow up" },
              ],
            }
          : op === "responses"
            ? {
                input: [
                  ...(bodyBase.input as unknown[]),
                  { role: "assistant", content: "reply" },
                  { role: "user", content: "follow up" },
                ],
              }
            : {
                ...bodyBase,
                contents: [
                  ...(bodyBase.contents as unknown[]),
                  { role: "model", parts: [{ text: "reply" }] },
                  { role: "user", parts: [{ text: "follow up" }] },
                ],
              };
    const s2 = extractConversationPrefixSignal(op, bodyTurn2, 14_500);
    expect(s2.fingerprintSource, `turn2 i=${i} op=${op}`).toBe(s1.fingerprintSource);
  }
});
