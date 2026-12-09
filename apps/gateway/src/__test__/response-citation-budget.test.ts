import { expect, test } from "bun:test";
import official from "../../../../tests/fixtures/protocol-json.json";
import { invokeInference, jsonBody } from "./proxy-response-harness.ts";

test.each([-1, 0, 1, 16])(
  "symptom: public model rewriting misbudgets citation growth at %i bytes relative to the limit",
  async (extraBytes) => {
    const maxBodyBytes = 1024;
    const provider = JSON.parse(jsonBody);
    provider.model = "x";
    const { type, ...urlCitation } = official.responsesHistory.content[0]!.annotations[0]!;
    provider.choices[0].message.annotations = [
      { type, url_citation: { ...urlCitation, title: "T" } },
    ];
    const providerBody = JSON.stringify(provider);
    const bytesWithoutTitle = Buffer.byteLength(
      providerBody
        .replace('"title":"T"', '"title":""')
        .replace('"model":"x"', '"model":"test-chat"'),
    );
    const replacement = "x".repeat(maxBodyBytes - bytesWithoutTitle + extraBytes);
    const result = await invokeInference(providerBody, {
      configOverrides: { maxBodyBytes },
      outputPolicy: "on_response",
      transformStreamContent: (value) => (value === "T" ? replacement : value),
    });
    expect(result.status).toBe(200);
    const accepted = extraBytes <= 0;
    if (accepted) expect(Buffer.byteLength(result.wire)).toBe(maxBodyBytes + extraBytes);
    expect(Buffer.byteLength(result.wire)).toBeLessThanOrEqual(maxBodyBytes);
    expect(JSON.parse(result.wire).choices[0].message.annotations[0].url_citation.title).toBe(
      accepted ? replacement : "",
    );
    expect(result.finalized).toEqual(["SETTLED"]);
  },
);
