import { expect, test } from "bun:test";
import {
  customerAsyncTaskResult,
  publicApiKeyHeaders,
  publicInferencePath,
} from "../public-inference.ts";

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

test("symptom: customerAsyncTaskResult leaks upstream_task_id and raw upstream error payloads on failed or succeeded async tasks", () => {
  const dirtyFailed = {
    id: "up_vid_999",
    task_id: "internal-task",
    upstream_task_id: "up_vid_999",
    request_id: "req-internal",
    model: "secret-upstream-model",
    upstream_billed: true,
    error: { code: "gpu_oom", message: "cuda stack trace" },
    error_message: "secret internal host 10.0.0.5 failed",
    provider: "vendor-secret",
    channel_id: "ch-internal-1",
    video_url: "https://cdn.example.test/should-not-appear.mp4",
  };
  expect(customerAsyncTaskResult("FAILED", dirtyFailed)).toEqual({});
  expect(customerAsyncTaskResult("CANCELLED", dirtyFailed)).toEqual({});

  const dirtySucceeded = {
    id: "up_vid_777",
    task_id: "internal-task-2",
    upstream_task_id: "up_vid_777",
    request_id: "req-internal-2",
    model: "secret-upstream-model",
    upstream_billed: false,
    error: null,
    error_message: "none",
    provider: "vendor-secret",
    channel_id: "ch-internal-2",
    status: "completed",
    progress: 100,
    duration: 4,
    resolution: "1280x720",
    size: "1280x720",
    url: "https://cdn.example.test/v.mp4",
    video_url: "https://cdn.example.test/v.mp4",
    outputs: [
      {
        id: "nested-up-id",
        upstream_task_id: "nested-up",
        provider: "nested-vendor",
        url: "https://cdn.example.test/v.mp4",
      },
    ],
  };
  expect(customerAsyncTaskResult("SUCCEEDED", dirtySucceeded)).toEqual({
    status: "completed",
    progress: 100,
    duration: 4,
    resolution: "1280x720",
    size: "1280x720",
    url: "https://cdn.example.test/v.mp4",
    video_url: "https://cdn.example.test/v.mp4",
    outputs: [{ url: "https://cdn.example.test/v.mp4" }],
  });
});
