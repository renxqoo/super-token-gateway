import { describe, expect, test } from "bun:test";
import { applyPiiGuard, createPiiGuard, isValidLuhn, scanPii } from "../index.ts";

describe("pure-TS PII & secret guard", () => {
  test("Luhn validator distinguishes real card numbers from non-Luhn or malformed numbers", () => {
    expect(isValidLuhn("4532015112830366")).toBe(true);
    expect(isValidLuhn("5425233430109903")).toBe(true);
    expect(isValidLuhn("378282246310005")).toBe(true);
    expect(isValidLuhn("4111111111111112")).toBe(false);
    expect(isValidLuhn("999999999999999999")).toBe(false);
    expect(isValidLuhn("0000000000000000")).toBe(false);
    expect(isValidLuhn("1234567890")).toBe(false);
  });

  test("redacts Luhn credit cards, SSN, email, phone, API keys, AWS keys, GitHub tokens, Bearer tokens, and PEM keys", () => {
    const sample = [
      "Email alice.dev+ops@example.com and flag --bob@corp.io",
      "Phones: 13812345678, (415) 555-0199, +44 20 7946 0958",
      "SSN: 123-45-6789",
      "Cards: 4532 0151 1283 0366 and 378282246310005",
      "Keys: sk-proj-0123456789abcdefghij, sk_A1b2C3d4E5-f6G7_H8I9J0K1L2M3",
      "AWS: AKIAIOSFODNN7EXAMPLE, GH: ghp_0123456789abcdefghij1234",
      "Auth: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig",
      "-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA\n-----END RSA PRIVATE KEY-----",
    ].join("\n");

    const result = applyPiiGuard(sample, { mode: "redact" });
    expect(result.action).toBe("redacted");
    expect(result.findings.length).toBeGreaterThanOrEqual(12);
    expect(result.text).toContain("Email [REDACTED_EMAIL] and flag --[REDACTED_EMAIL]");
    expect(result.text).toContain("Phones: [REDACTED_PHONE], [REDACTED_PHONE], [REDACTED_PHONE]");
    expect(result.text).toContain("SSN: [REDACTED_SSN]");
    expect(result.text).toContain("Cards: [REDACTED_CARD] and [REDACTED_CARD]");
    expect(result.text).toContain("Keys: [REDACTED_API_KEY], [REDACTED_API_KEY]");
    expect(result.text).toContain("AWS: [REDACTED_AWS_KEY], GH: [REDACTED_GH_TOKEN]");
    expect(result.text).toContain("Auth: Bearer [REDACTED_TOKEN]");
    expect(result.text).toContain("[REDACTED_PRIVATE_KEY]");
    expect(result.text).not.toContain("4532");
    expect(result.text).not.toContain("123-45-6789");
    expect(result.text).not.toContain("AKIAIOSFODNN7EXAMPLE");
    expect(result.text).not.toContain("MIIEpAIBAAKCAQEA");
  });

  test("produces zero false positives on ordinary numbers, invalid card checksums, short sk_ tokens, and dates", () => {
    const clean =
      "Order 999999999999999999, tracking 4111-1111-1111-1112, date 2026-12-21, invalid SSN 000-12-3456 and 900-12-3456, plain id 1234567890, ref sk_item, version v1.2.3.";
    const result = applyPiiGuard(clean, { mode: "redact" });
    expect(result.action).toBe("pass");
    expect(result.findings).toEqual([]);
    expect(result.text).toBe(clean);
  });

  test("supports block mode, off mode, and custom regex rules", () => {
    const text = "Customer badge EMP-998877 with email dev@acme.io";
    const blocked = applyPiiGuard(text, { mode: "block" });
    expect(blocked.action).toBe("blocked");
    expect(blocked.text).toBe(text);
    expect(blocked.findings.map((f) => f.rule)).toEqual(["email"]);

    const disabled = applyPiiGuard(text, { mode: "off" });
    expect(disabled.action).toBe("pass");
    expect(disabled.findings).toEqual([]);
    expect(disabled.text).toBe(text);

    const guard = createPiiGuard({
      mode: "redact",
      enabledRules: ["email"],
      customRules: [
        {
          name: "employee_badge",
          pattern: /EMP-\d{6}/,
          replacement: "[REDACTED_BADGE]",
        },
      ],
    });
    const custom = guard.inspect(text);
    expect(custom.action).toBe("redacted");
    expect(custom.text).toBe("Customer badge [REDACTED_BADGE] with email [REDACTED_EMAIL]");
    expect(scanPii("clean text").length).toBe(0);
  });

  test("symptom: truncated PEM private key without END footer redacts key body while preserving non-PEM text", () => {
    const truncated = [
      "Leaked key:",
      "-----BEGIN RSA PRIVATE KEY-----",
      "MIIEpAIBAAKCAQEA7VJTUt9Us8cKjMzEfYyjiWA4R4/M2bS1+fWIcPm1",
      "xV7Y2Z9a1B3c4D5e6F7g8H9i0J1k2L3m4N5o6P7q8R9s0T==",
      "Sorry, it got cut off",
    ].join("\n");

    const result = applyPiiGuard(truncated, { mode: "redact" });
    expect(result.action).toBe("redacted");
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.rule).toBe("private_key");
    expect(result.text).toBe("Leaked key:\n[REDACTED_PRIVATE_KEY]\nSorry, it got cut off");
    expect(result.text).not.toContain("MIIEpAIBAAKCAQEA");
    expect(result.text).not.toContain("xV7Y2Z9a1B3c4D5e6F7g8H9i0");

    const jsonWrapped = '{"pem":"-----BEGIN PRIVATE KEY-----\nMIIEvgIBADANBgkqhkiG9w0BAQEF"}';
    const jsonResult = applyPiiGuard(jsonWrapped, { mode: "redact" });
    expect(jsonResult.action).toBe("redacted");
    expect(jsonResult.text).toBe('{"pem":"[REDACTED_PRIVATE_KEY]"}');
  });

  test("symptom: createPiiGuard reuses pre-compiled global custom regexes deterministically across repeated inspect calls", () => {
    const callerRegex = /EMP-\d{6}/g;
    callerRegex.lastIndex = 7;

    const guard = createPiiGuard({
      mode: "redact",
      enabledRules: [],
      customRules: [
        { name: "badge", pattern: callerRegex, replacement: "[REDACTED_BADGE]" },
        { name: "ticket", pattern: "TKT-[0-9]{4}", replacement: "[REDACTED_TICKET]" },
      ],
    });

    expect(callerRegex.lastIndex).toBe(7);

    const sampleA = "First EMP-111111 and second EMP-222222 for TKT-9001";
    const sampleB = "Clean message without identifiers";
    const sampleC = "Single EMP-333333 with TKT-4242";

    for (let i = 0; i < 5; i++) {
      const resA = guard.inspect(sampleA);
      expect(resA.action).toBe("redacted");
      expect(resA.text).toBe(
        "First [REDACTED_BADGE] and second [REDACTED_BADGE] for [REDACTED_TICKET]",
      );
      expect(resA.findings.map((f) => f.rule)).toEqual(["badge", "badge", "ticket"]);

      const resB = guard.inspect(sampleB);
      expect(resB.action).toBe("pass");
      expect(resB.findings).toEqual([]);

      const resC = guard.inspect(sampleC);
      expect(resC.action).toBe("redacted");
      expect(resC.text).toBe("Single [REDACTED_BADGE] with [REDACTED_TICKET]");
      expect(resC.findings.map((f) => f.rule)).toEqual(["badge", "ticket"]);
    }

    expect(callerRegex.lastIndex).toBe(7);
  });
});
