import { expect, test } from "bun:test";
import { publicApiKeyHeaders, publicInferencePath } from "../public-inference.ts";

test.each([
  [true, "/v1beta/models/vendor%2Fgemini%3Apro:streamGenerateContent?alt=sse"],
  [false, "/v1beta/models/vendor%2Fgemini%3Apro:generateContent"],
])(
  "a Gemini request with stream=%p addresses the encoded model in the native action path",
  (stream, path) => {
    expect(publicInferencePath("gemini", "vendor/gemini:pro", stream)).toBe(path);
  },
);

test("a path-routed operation ignores the model and stream flag", () => {
  expect(publicInferencePath("chat", "vendor/gemini:pro", true)).toBe(
    publicInferencePath("chat", "other", false),
  );
});

test.each([
  ["messages", { "x-api-key": "sk-test" }],
  ["gemini", { "x-goog-api-key": "sk-test" }],
  ["chat", { authorization: "Bearer sk-test" }],
  ["images", { authorization: "Bearer sk-test" }],
] as const)(
  "a %s client presents its key in the protocol's native header",
  (operation, headers) => {
    expect(publicApiKeyHeaders(operation, "sk-test")).toEqual(headers);
  },
);
