import { describe, expect, spyOn, test } from "bun:test";
import { compileProviderBinding, type DeclarativeProvider } from "../index.ts";
import { planDeclarativeRequest } from "../plan.ts";

const provider: DeclarativeProvider = {
  name: "fixture",
  version: "1.0.0",
  source: "builtin",
  plugin_id: null,
  kind: "DECLARATIVE",
  config: {
    base_dialect: "openai_chat",
    usage_dialect: "openai",
    auth: { scheme: "none" },
    endpoints: { chat: { path: "/v1/chat/completions" } },
    token_count: {
      chat: { path: "/v1/chat/count_tokens", input_tokens_path: "input_tokens" },
    },
  },
};

const signer = { staticHeader: () => null, sign: async () => {} };

const binding = compileProviderBinding(provider, {
  baseUrl: "https://upstream.example",
  upstreamModel: "model-1",
  channelAdapterConfig: undefined,
  routeAdapterOverrides: undefined,
  requestPolicy: undefined,
});

const baseBody = {
  model: "model-1",
  messages: [{ role: "user", content: "hello world" }],
};

describe("AI-3 planDeclarativeRequest hot-path gating", () => {
  test("includeTokenCount: false skips planProviderTokenCount and avoids second JSON serialization", () => {
    const stringifySpy = spyOn(JSON, "stringify");
    try {
      stringifySpy.mockClear();
      const withDefault = planDeclarativeRequest({
        binding,
        signer,
        operation: "chat",
        clientBody: baseBody,
        isStream: false,
      });
      expect(withDefault?.tokenCount?.url.pathname).toBe("/v1/chat/count_tokens");
      const defaultCalls = stringifySpy.mock.calls.length;

      stringifySpy.mockClear();
      const skipped = planDeclarativeRequest({
        binding,
        signer,
        operation: "chat",
        clientBody: baseBody,
        isStream: false,
        includeTokenCount: false,
      });
      expect(skipped?.tokenCount).toBeUndefined();
      expect(stringifySpy.mock.calls.length).toBeLessThan(defaultCalls);
    } finally {
      stringifySpy.mockRestore();
    }
  });

  test("estimateInputTokens false or omitted skips measureOutboundInput completely", () => {
    const omitted = planDeclarativeRequest({
      binding,
      signer,
      operation: "chat",
      clientBody: baseBody,
      isStream: false,
      includeTokenCount: false,
    });
    expect(omitted?.inputMeasurement).toBeUndefined();

    const explicitFalse = planDeclarativeRequest({
      binding,
      signer,
      operation: "chat",
      clientBody: baseBody,
      isStream: false,
      estimateInputTokens: false,
      includeTokenCount: false,
    });
    expect(explicitFalse?.inputMeasurement).toBeUndefined();

    const explicitTrue = planDeclarativeRequest({
      binding,
      signer,
      operation: "chat",
      clientBody: baseBody,
      isStream: false,
      estimateInputTokens: true,
      includeTokenCount: false,
    });
    expect(explicitTrue?.inputMeasurement).toMatchObject({
      coverage: "complete",
      reservationBasis: "wire",
    });
  });

  test("alreadyValidated: true skips redundant validateMeteredRequest when payload preserves metering", () => {
    const invalidMeteringBody = {
      ...baseBody,
      n: 2,
    };
    expect(() =>
      planDeclarativeRequest({
        binding,
        signer,
        operation: "chat",
        clientBody: invalidMeteringBody,
        isStream: false,
        alreadyValidated: false,
        includeTokenCount: false,
      }),
    ).toThrow("Only one generation candidate is supported");

    const skipped = planDeclarativeRequest({
      binding,
      signer,
      operation: "chat",
      clientBody: invalidMeteringBody,
      isStream: false,
      alreadyValidated: true,
      includeTokenCount: false,
    });
    expect(skipped).not.toBeNull();
    expect(typeof skipped?.body).toBe("string");
  });
});
