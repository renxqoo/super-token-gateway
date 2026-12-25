import { describe, expect, test } from "bun:test";
import type { DeclarativeProviderConfig } from "@gateway/ai";
import { UpstreamPreDispatchError } from "@gateway/contracts";
import { buildAsyncTaskCancelUrl, buildAsyncTaskStatusUrl, getProviderPreset } from "../index.ts";

function makeBaseConfig(
  overrides: Partial<DeclarativeProviderConfig> = {},
): DeclarativeProviderConfig {
  return {
    ...getProviderPreset("openai")!.config,
    ...overrides,
  };
}

describe("async task poll and cancel URL builders", () => {
  test("symptom: buildAsyncTaskStatusUrl and buildAsyncTaskCancelUrl deduplicate /v1 baseUrl prefix and support batches operation", () => {
    const openaiConfig = makeBaseConfig();

    expect(buildAsyncTaskStatusUrl("https://api.openai.com/v1", openaiConfig, "vid_123").href).toBe(
      "https://api.openai.com/v1/videos/vid_123",
    );

    expect(buildAsyncTaskCancelUrl("https://api.openai.com/v1", openaiConfig, "vid_123").href).toBe(
      "https://api.openai.com/v1/videos/vid_123/cancel",
    );

    expect(
      buildAsyncTaskStatusUrl("https://api.openai.com/v1", openaiConfig, "batch_456", "batches")
        .href,
    ).toBe("https://api.openai.com/v1/batches/batch_456");

    expect(
      buildAsyncTaskCancelUrl("https://api.openai.com/v1", openaiConfig, "batch_456", "batches")
        .href,
    ).toBe("https://api.openai.com/v1/batches/batch_456/cancel");

    const customBatchConfig = makeBaseConfig({
      endpoints: {
        ...openaiConfig.endpoints,
        batches: { path: "/proxy/v2/batches" },
      },
    });
    expect(
      buildAsyncTaskStatusUrl(
        "https://api.example.com/proxy/v2",
        customBatchConfig,
        "batch/789",
        "batches",
      ).href,
    ).toBe("https://api.example.com/proxy/v2/batches/batch%2F789");
    expect(
      buildAsyncTaskCancelUrl(
        "https://api.example.com/proxy/v2",
        customBatchConfig,
        "batch/789",
        "batches",
      ).href,
    ).toBe("https://api.example.com/proxy/v2/batches/batch%2F789/cancel");
  });

  test("symptom: buildAsyncTaskStatusUrl rejects query_path omitting both task_id placeholder and query_param", () => {
    const missingIdConfig = makeBaseConfig({
      async_task_config: {
        query_path: "/v1/tasks/status",
      },
    });

    let caught: unknown;
    try {
      buildAsyncTaskStatusUrl("https://api.example.com/v1", missingIdConfig, "task_123");
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(UpstreamPreDispatchError);
    expect((caught as UpstreamPreDispatchError).code).toBe("unsafe_upstream");

    const placeholderConfig = makeBaseConfig({
      async_task_config: {
        query_path: "/v1/tasks/${task_id}",
      },
    });
    expect(
      buildAsyncTaskStatusUrl("https://api.example.com/v1", placeholderConfig, "task_123").href,
    ).toBe("https://api.example.com/v1/tasks/task_123");

    const queryParamConfig = makeBaseConfig({
      async_task_config: {
        query_path: "/v1/tasks/status",
        query_param: "task_id",
      },
    });
    expect(
      buildAsyncTaskStatusUrl("https://api.example.com/v1", queryParamConfig, "task_123").href,
    ).toBe("https://api.example.com/v1/tasks/status?task_id=task_123");
  });

  test("symptom: buildAsyncTaskStatusUrl and buildAsyncTaskCancelUrl reject origin-escaping paths", () => {
    for (const unsafePath of [
      "//attacker.com/steal/${task_id}",
      "http://evil.com/tasks/${task_id}",
      "/v1/tasks\\..\\secret/${task_id}",
      "/v1/tasks/${task_id}\r\nX-Injected: 1",
    ]) {
      const cfg = makeBaseConfig({
        async_task_config: { query_path: unsafePath },
      });
      let caught: unknown;
      try {
        buildAsyncTaskStatusUrl("https://api.example.com/v1", cfg, "task_123");
      } catch (err) {
        caught = err;
      }
      expect(caught, unsafePath).toBeInstanceOf(UpstreamPreDispatchError);
      expect((caught as UpstreamPreDispatchError).code, unsafePath).toBe("unsafe_upstream");
    }

    const unsafeEndpointConfig = makeBaseConfig({
      endpoints: {
        batches: { path: "//attacker.com/batches" },
      },
    });
    expect(() =>
      buildAsyncTaskStatusUrl(
        "https://api.example.com/v1",
        unsafeEndpointConfig,
        "batch_1",
        "batches",
      ),
    ).toThrow(UpstreamPreDispatchError);
    expect(() =>
      buildAsyncTaskCancelUrl(
        "https://api.example.com/v1",
        unsafeEndpointConfig,
        "batch_1",
        "batches",
      ),
    ).toThrow(UpstreamPreDispatchError);
  });
});
