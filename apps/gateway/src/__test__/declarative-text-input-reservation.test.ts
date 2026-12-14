import { expect, test } from "bun:test";
import { getBuiltinProvider } from "@gateway/plugin-engine";
import { invokeInference, jsonBody } from "./proxy-response-harness.ts";

test("symptom: a valid DeepSeek Chat thinking switch forces the full input reservation", async () => {
  const preset = getBuiltinProvider("deepseek")!.provider_config;
  const { text_input_controls: controls, ...customProvider } = preset;
  if (!controls) throw new Error("Expected declared DeepSeek controls");
  const rates = {
    input_tokens: { numerator: "1", denominator: "1" },
    output_tokens: { numerator: "2", denominator: "1" },
  };
  for (const [thinking, configured, estimates] of [
    [{ type: "disabled" }, "builtin", true],
    [{ type: "enabled" }, "builtin", true],
    [null, "builtin", true],
    [{ type: "disabled" }, "override", true],
    [{ type: "disabled" }, "absent", false],
    [{ type: "other" }, "builtin", false],
    [{ type: "disabled", unexpected: "text" }, "builtin", false],
  ] as const) {
    const run = (content: string) =>
      invokeInference(jsonBody, {
        upstreamConfig: configured === "builtin" ? preset : customProvider,
        overrides: configured === "override" ? { text_input_controls: controls } : {},
        upstreamModel: "deepseek-flash",
        customerRates: rates,
        supplierRates: rates,
        fields: { thinking, max_tokens: 32, messages: [{ role: "user", content }] },
      });
    const result = await run("hello");
    expect(result.finalized).toEqual(["SETTLED"]);
    expect(JSON.parse(result.dispatchedBodies[0]!).thinking).toEqual(thinking);
    const condition = `${configured} ${JSON.stringify(thinking)}`;
    if (estimates) {
      const longer = await run("hello ".repeat(30));
      expect(Number(result.requestedCustomerAtoms), condition).toBeLessThan(
        Number(longer.requestedCustomerAtoms),
      );
      expect(Number(longer.requestedCustomerAtoms), condition).toBeLessThan(1064);
    } else expect(result.requestedCustomerAtoms, condition).toBe("1064");
  }
});

const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const inline = {
  type: "image_url",
  image_url: { url: "data:image/png;base64," + png, detail: "auto" },
};
const official = "https://api.deepseek.com";
const flash = "deepseek-flash";

function imageTurn(
  parts: unknown[],
  mockBaseUrl = official,
  upstreamModel = flash,
  extra: Record<string, unknown> = {},
) {
  const messages = [
    { role: "user", content: [{ type: "text", text: "look" }, ...parts] },
    { role: "assistant", content: "OK" },
    { role: "user", content: "continue", displayLabel: "demo" },
  ];
  return invokeInference(jsonBody, {
    mockBaseUrl,
    upstreamKind: "deepseek",
    upstreamModel,
    inputTokenCeiling: 1048576,
    heldAtoms: "1100000",
    fields: { messages, max_tokens: 32, ...extra },
  });
}

test.each([1, 2])(
  "symptom: Flash reserves the full input ceiling for a follow-up with %i inline image(s)",
  async (count) => {
    const result = await imageTurn(Array.from({ length: count }, () => inline));
    expect(result.status).toBe(200);
    expect(result.finalized).toEqual(["SETTLED"]);
    const sent = result.dispatchedBodies[0]!;
    expect(JSON.parse(sent).messages[0].content.slice(1)).toEqual(
      Array.from({ length: count }, () => inline),
    );
    const textBytes = Buffer.byteLength(sent.replaceAll(png, ""));
    const held = String(textBytes + 128 + 3 * 32 + count * 1024 + 32);
    expect(result.requestedSupplierAtoms).toBe(held);
    expect(result.requestedCustomerAtoms).toBe(held);
    expect(result.settledUsages[0]).toMatchObject({ input_tokens: "3", output_tokens: "2" });
  },
);

test.each([
  ["different endpoint", "https://api.deepseek.com.example.test", flash, [inline], {}],
  ["different model", official, "another-model", [inline], {}],
  [
    "mixed external image",
    official,
    flash,
    [inline, { type: "image_url", image_url: { url: "https://example.test/p.png" } }],
    {},
  ],
  ["unknown control", official, flash, [inline], { vendor_feature: true }],
  ["unknown attachment", official, flash, [inline, { type: "file", file: { file_id: "ref" } }], {}],
  ["unrecognized image field", official, flash, [{ ...inline, context_id: "remote" }], {}],
] as const)("a known image bound cannot authorize %s", async (_, url, model, parts, extra) => {
  const result = await imageTurn([...parts], url, model, extra);
  expect(result.status).toBe(200);
  expect(result.requestedSupplierAtoms).toBe(String(1048576 + 32));
});

test.each(["displayLabel", "stepSeq"])(
  "symptom: a second model with its own image bound reserves the entire balance for client field %s",
  async (field) => {
    const result = await invokeInference(jsonBody, {
      mockBaseUrl: "https://vision.example.test",
      upstreamModel: "another-vision-model",
      upstreamConfig: {
        ...getBuiltinProvider("openai")!.provider_config,
        model_profiles: {
          "another-vision-model": { input_image_tokens: { chat: { max_tokens_per_image: 701 } } },
        },
      },
      inputTokenCeiling: 1048576,
      heldAtoms: "1100000",
      fields: {
        messages: [{ role: "user", content: [inline, inline], [field]: "tag" }],
        max_tokens: 32,
      },
    });
    expect(result.status).toBe(200);
    const body = result.dispatchedBodies[0]!;
    expect(JSON.parse(body).messages[0]).toEqual({
      role: "user",
      content: [inline, inline],
      [field]: "tag",
    });
    const expected = String(Buffer.byteLength(body.replaceAll(png, "")) + 160 + 2 * 701 + 32);
    expect(result.requestedSupplierAtoms).toBe(expected);
    expect(result.requestedCustomerAtoms).toBe(expected);
    expect(result.finalized).toEqual(["SETTLED"]);
  },
);

test("an undeclared provider cannot inherit an image bound by imitating a model name and URL", async () => {
  const result = await invokeInference(jsonBody, {
    mockBaseUrl: official,
    upstreamModel: flash,
    upstreamKind: "openai",
    inputTokenCeiling: 1048576,
    heldAtoms: "1100000",
    fields: { messages: [{ role: "user", content: [inline] }], max_tokens: 32 },
  });
  expect(result.status).toBe(200);
  expect(result.requestedSupplierAtoms).toBe(String(1048576 + 32));
});
