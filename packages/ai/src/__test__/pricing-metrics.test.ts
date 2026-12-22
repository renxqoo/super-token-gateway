import { describe, expect, test } from "bun:test";
import { extractCustomMetrics, extractRequestPricingMetrics } from "../pricing-metrics.ts";

describe("packages/ai request & custom pricing metrics extraction", () => {
  test("extracts exact terminating decimal megapixels, steps, documents, fps, and seconds", () => {
    const img = extractRequestPricingMetrics("images", {
      size: "1024x2048",
      n: 2,
      steps: 25,
    });
    expect(img).toEqual({
      n: "2",
      width: "1024",
      height: "2048",
      megapixels: "2",
      steps: "25",
      documents: "0",
      fps: "0",
      seconds: "0",
    });

    const imgFrac = extractRequestPricingMetrics("images", {
      width: 1792,
      height: 1024,
      num_inference_steps: 30,
    });
    expect(imgFrac.megapixels).toBe("1.75");
    expect(imgFrac.steps).toBe("30");

    const rerank = extractRequestPricingMetrics("rerank", {
      documents: ["a", "b", "c"],
    });
    expect(rerank.documents).toBe("3");

    const vid = extractRequestPricingMetrics("videos", {
      seconds: "7.5",
      fps: 24,
    });
    expect(vid.seconds).toBe("7.5");
    expect(vid.fps).toBe("24");
  });

  test("extracts safe dot-path custom metrics and blocks prototype pollution paths", () => {
    const extracted = extractCustomMetrics(
      { usage: { compute_seconds: 12.5 }, extra: { quality: "2" } },
      [
        { name: "compute_sec", source: "response", path: "usage.compute_seconds", ceiling: "600" },
        { name: "quality", source: "response", path: "extra.quality", ceiling: "10" },
        {
          name: "missing_def",
          source: "response",
          path: "usage.none",
          default_value: "3",
          ceiling: "10",
        },
        { name: "req_only", source: "request", path: "extra.quality", default_value: "9" },
        {
          name: "unsafe",
          source: "response",
          path: "__proto__.polluted",
          default_value: "0",
          ceiling: "10",
        },
      ],
      "response",
    );
    expect(extracted).toEqual({
      compute_sec: "12.5",
      quality: "2",
      missing_def: "3",
      unsafe: "0",
    });
  });
});
