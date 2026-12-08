import { describe, expect, test } from "bun:test";
import { extractConversationPrefixSignal } from "../prefix-fingerprint.ts";
import { classifyUpstreamErrorSubcode, classifyUpstreamSemanticError } from "../sse.ts";

describe("prefix fingerprint and SSE substantive detection", () => {
  test("chat fingerprint stays stable across turns and across reordered tools without mutating body", () => {
    const longSys = "S".repeat(3500);
    const toolsA = [
      {
        type: "function",
        function: { name: "zebra", parameters: { properties: { b: {}, a: {} } } },
      },
      { type: "function", function: { name: "alpha", parameters: { properties: { x: {} } } } },
    ];
    const toolsB = [toolsA[1]!, toolsA[0]!];
    const turn1 = {
      messages: [
        { role: "system", content: longSys },
        { role: "user", content: "First question about invoices" },
      ],
      tools: toolsA,
    };
    const turn2 = {
      messages: [
        { role: "system", content: longSys },
        { role: "user", content: "First question about invoices" },
        { role: "assistant", content: "Here is the answer." },
        { role: "user", content: "Follow-up turn 2" },
      ],
      tools: toolsB,
    };
    const sig1 = extractConversationPrefixSignal("chat", turn1, 4000);
    const sig2 = extractConversationPrefixSignal("chat", turn2, 4200);
    expect(sig1.fingerprintSource).toBeDefined();
    expect(sig1.fingerprintSource).toBe(sig2.fingerprintSource);
    expect((turn1.tools[0] as { function: { name: string } }).function.name).toBe("zebra");
  });

  test("short prompts without cache_control skip automatic fingerprinting", () => {
    const sig = extractConversationPrefixSignal(
      "chat",
      { messages: [{ role: "user", content: "hi" }] },
      2,
    );
    expect(sig.fingerprintSource).toBeUndefined();
    expect(sig.hasExplicitCacheControl).toBe(false);
  });

  test("long template first turn differentiates by tail bytes and handles multimodal safely", () => {
    const sharedPrefix = "TEMPLATE_".repeat(500);
    const reqA = {
      messages: [{ role: "user", content: `${sharedPrefix}DOC_ALPHA` }],
    };
    const reqB = {
      messages: [{ role: "user", content: `${sharedPrefix}DOC_BETA` }],
    };
    const a = extractConversationPrefixSignal("chat", reqA, 5000);
    const b = extractConversationPrefixSignal("chat", reqB, 5000);
    expect(a.fingerprintSource).toBeDefined();
    expect(a.fingerprintSource).not.toBe(b.fingerprintSource);

    const hugeBase64 = "A".repeat(200_000);
    const imgReq = {
      messages: [
        {
          role: "user",
          content: [
            { type: "image_url", image_url: { url: `data:image/png;base64,${hugeBase64}` } },
          ],
        },
      ],
    };
    const imgSig = extractConversationPrefixSignal("chat", imgReq, 5000);
    expect(imgSig.fingerprintSource).toBeDefined();
    expect(imgSig.fingerprintSource!.length).toBeLessThan(2000);
  });

  test("messages and gemini protocols detect cache_control and extended TTL", () => {
    const msgSig = extractConversationPrefixSignal(
      "messages",
      {
        system: [
          { type: "text", text: "System prompt", cache_control: { type: "ephemeral", ttl: "1h" } },
        ],
        messages: [{ role: "user", content: "Hello" }],
      },
      100,
    );
    expect(msgSig.hasExplicitCacheControl).toBe(true);
    expect(msgSig.extendedCacheTtl).toBe(true);
    expect(msgSig.fingerprintSource).toBeDefined();

    const gemSig = extractConversationPrefixSignal(
      "gemini",
      {
        systemInstruction: { parts: [{ text: "G".repeat(3500) }] },
        contents: [{ role: "user", parts: [{ text: "Question 1" }] }],
      },
      3600,
    );
    expect(gemSig.fingerprintSource).toContain("Question 1");
  });

  test("classifyUpstreamErrorSubcode separates quota depletion on 400/402/429 from normal 429 and auth errors", () => {
    expect(classifyUpstreamErrorSubcode(402, {})).toBe("upstream_quota_depleted");
    expect(
      classifyUpstreamErrorSubcode(429, {
        error: { code: "insufficient_quota", message: "exceeded" },
      }),
    ).toBe("upstream_quota_depleted");
    expect(
      classifyUpstreamErrorSubcode(400, {
        error: {
          type: "invalid_request_error",
          message: "Your credit balance is too low to access the API",
        },
      }),
    ).toBe("upstream_quota_depleted");
    expect(
      classifyUpstreamErrorSubcode(429, {
        error: { code: "rate_limit_exceeded", message: "slow down" },
      }),
    ).toBe("rate_limited_429");
    expect(classifyUpstreamErrorSubcode(401, { error: { code: "invalid_api_key" } })).toBe(
      "auth_error",
    );
    expect(classifyUpstreamErrorSubcode(400, { error: { message: "bad parameter" } })).toBeNull();
  });

  test("Gemini per-minute 429 whose message says 'exceeded your current quota' stays a rate limit, not quota depletion", () => {
    expect(
      classifyUpstreamErrorSubcode(429, {
        error: {
          code: 429,
          status: "RESOURCE_EXHAUSTED",
          message:
            "You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://ai.google.dev/gemini-api/docs/rate-limits.",
        },
      }),
    ).toBe("rate_limited_429");
    expect(
      classifyUpstreamErrorSubcode(429, {
        error: {
          type: "insufficient_quota",
          message: "You exceeded your current quota, please check your plan and billing details.",
        },
      }),
    ).toBe("upstream_quota_depleted");
  });

  test("classifyUpstreamSemanticError identifies context-window and content-policy rejections across providers without false positives", () => {
    expect(
      classifyUpstreamSemanticError(400, {
        error: {
          code: "context_length_exceeded",
          message: "This model's maximum context length is 128000 tokens.",
        },
      }),
    ).toBe("context_window_exceeded");
    expect(
      classifyUpstreamSemanticError(400, {
        error: {
          type: "invalid_request_error",
          message: "prompt is too long: 210000 tokens > 200000 maximum",
        },
      }),
    ).toBe("context_window_exceeded");
    expect(
      classifyUpstreamSemanticError(413, {
        error: { type: "request_too_large", message: "Request exceeds limit" },
      }),
    ).toBe("context_window_exceeded");
    expect(
      classifyUpstreamSemanticError(400, {
        error: {
          code: "content_policy_violation",
          message: "Your request was rejected as a result of our safety system.",
        },
      }),
    ).toBe("content_policy_violation");
    expect(
      classifyUpstreamSemanticError(400, {
        error: {
          code: "content_filter",
          message:
            "The response was filtered due to the prompt triggering Azure OpenAI's content management policy.",
        },
      }),
    ).toBe("content_policy_violation");
    expect(
      classifyUpstreamSemanticError(400, {
        error: { type: "invalid_request_error", message: "temperature must be <= 2" },
      }),
    ).toBeNull();
    expect(
      classifyUpstreamSemanticError(429, {
        error: { code: "context_length_exceeded", message: "context length exceeded" },
      }),
    ).toBeNull();
    expect(
      classifyUpstreamSemanticError(500, {
        error: { code: "content_policy_violation", message: "content policy" },
      }),
    ).toBeNull();
  });
});
