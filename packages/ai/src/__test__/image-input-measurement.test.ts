import { expect, test } from "bun:test";
import { planDeclarativeRequest } from "../plan.ts";
import {
  compileProviderBinding,
  type ProviderAdapterOverrides,
  type DeclarativeProvider,
} from "../index.ts";

const baseUrl = "https://vision.example.test";
const upstreamModel = "example-vision";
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
  },
};
const signer = { staticHeader: () => null, sign: async () => {} };

const imageData = "aGVsbG8=";
const imageUrl = "data:image/png;base64," + imageData;
const imageChat = {
  messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: imageUrl } }] }],
};
const imageBound = (max_tokens_per_image: number) => ({ max_tokens_per_image });

test.each([
  ["chat", "openai_chat", "openai", imageChat],
  [
    "responses",
    "openai_responses",
    "openai",
    { input: [{ role: "user", content: [{ type: "input_image", image_url: imageUrl }] }] },
  ],
  [
    "messages",
    "anthropic_messages",
    "anthropic",
    {
      max_tokens: 32,
      messages: [
        {
          role: "user",
          content: [
            { type: "image", source: { type: "base64", media_type: "image/png", data: imageData } },
          ],
        },
      ],
    },
  ],
  [
    "gemini",
    "gemini",
    "gemini",
    {
      contents: [
        { role: "user", parts: [{ inlineData: { mimeType: "image/png", data: imageData } }] },
      ],
    },
  ],
] as const)(
  "symptom: %s ignores the bound for a native inline image",
  (protocol, base_dialect, usage_dialect, body) => {
    const config = {
      ...provider.config,
      base_dialect,
      usage_dialect,
      ...(protocol === "gemini" && { model_field: null, stream_field: null }),
      endpoints: {
        default: {
          path:
            protocol === "gemini" ? "/v1/models/${encoded_model}:generateContent" : "/v1/generate",
        },
      },
      model_profiles: { [upstreamModel]: { input_image_tokens: { [protocol]: imageBound(456) } } },
    };
    function measure(
      clientBody: Record<string, unknown>,
      routeAdapterOverrides?: ProviderAdapterOverrides,
    ) {
      return planDeclarativeRequest({
        binding: compileProviderBinding(
          { ...provider, config },
          {
            baseUrl,
            upstreamModel,
            channelAdapterConfig: undefined,
            routeAdapterOverrides,
            requestPolicy: undefined,
          },
        ),
        operation: protocol,
        signer,
        clientBody,
        isStream: false,
        estimateInputTokens: true,
      });
    }
    const plan = measure(body);
    if (typeof plan?.body !== "string") throw new Error("Expected JSON");
    expect(plan.body).toContain(imageData);
    expect(plan.inputMeasurement).toMatchObject({
      coverage: "media",
      reservationBasis: "wire_with_images",
      mediaEstimateTokens: 456,
      wireTokens: Buffer.byteLength(plan.body.replace(imageData, "")) + 160,
    });
    const mixed = JSON.parse(JSON.stringify(body));
    const parts =
      mixed.contents?.[0].parts ?? mixed.input?.[0].content ?? mixed.messages[0].content;
    const link = "https://vision.example.test/image.png";
    const remote = {
      chat: { type: "image_url", image_url: { url: link } },
      responses: { type: "input_image", image_url: link },
      messages: { type: "image", source: { type: "url", url: link } },
      gemini: { fileData: { mimeType: "image/png", fileUri: link } },
    };
    parts.push(remote[protocol]);
    expect(measure(mixed)?.inputMeasurement?.reservationBasis).toBe("ceiling");
    if (protocol === "gemini")
      expect(
        measure(body, { path_override: "/v1/fixed:generateContent" })?.inputMeasurement
          ?.reservationBasis,
      ).toBe("ceiling");
  },
);

test("image bounds follow the converted protocol, model and adapter precedence, with exact endpoint scope", () => {
  const plan = (
    channel?: ProviderAdapterOverrides,
    route?: ProviderAdapterOverrides,
    model = upstreamModel,
  ) => {
    const binding = compileProviderBinding(
      {
        ...provider,
        config: {
          ...provider.config,
          base_dialect: "openai_responses",
          endpoints: { chat: { path: "/v1/responses" } },
          model_profiles: {
            "*": { input_image_tokens: { chat: imageBound(30), responses: imageBound(40) } },
            [upstreamModel]: { input_image_tokens: { responses: imageBound(50) } },
          },
        },
      },
      {
        baseUrl,
        upstreamModel: model,
        channelAdapterConfig: channel,
        routeAdapterOverrides: route,
        requestPolicy: undefined,
      },
    );
    return planDeclarativeRequest({
      binding,
      operation: "chat",
      signer,
      clientBody: imageChat,
      isStream: false,
      estimateInputTokens: true,
    })?.inputMeasurement;
  };
  const channel = { model_profile: { input_image_tokens: { responses: imageBound(60) } } };
  const route = {
    model_profile: {
      input_image_tokens: {
        responses: { ...imageBound(70), endpoints: [baseUrl + "/v1/responses"] },
      },
    },
  };
  expect(plan(undefined, undefined, "other")?.mediaEstimateTokens).toBe(40);
  expect(plan()?.mediaEstimateTokens).toBe(50);
  expect(plan(channel)?.mediaEstimateTokens).toBe(60);
  expect(
    plan(channel, { model_profile: { input_image_tokens: { chat: imageBound(99) } } })
      ?.mediaEstimateTokens,
  ).toBe(60);
  expect(plan(channel, route)?.mediaEstimateTokens).toBe(70);
  expect(plan(channel, { ...route, path_override: { path: "/wrong" } })?.reservationBasis).toBe(
    "ceiling",
  );
  expect(
    plan(channel, {
      ...route,
      request_transforms: [{ op: "force_set", path: "model", value: "other" }],
    })?.reservationBasis,
  ).toBe("ceiling");
});
