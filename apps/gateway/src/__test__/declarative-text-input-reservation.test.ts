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
