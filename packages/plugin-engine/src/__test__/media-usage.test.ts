import { expect, test } from "bun:test";
import type { Operation } from "@gateway/kernel";
import type { UsageAliasRule } from "@gateway/ledger";
import {
  countImageArtifacts,
  createProviderMediaStream,
  getBuiltinProvider,
  mergeAdapterOverrides,
} from "../index.ts";

const SEED = 20261130;
const pagesAlias: UsageAliasRule = { target: "pages", source_path: "meter.pages" };

function makeRng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function meter(
  frames: Record<string, unknown>[],
  aliases: UsageAliasRule[],
  operation: Operation = "completions",
) {
  const stream = createProviderMediaStream(
    operation,
    "gemini",
    mergeAdapterOverrides(getBuiltinProvider("gemini")!.provider_config, {
      usage_aliases: aliases,
    }),
  );
  for (const body of frames) {
    const data = JSON.stringify(body);
    stream.observe({ event: "message", id: "", data, wire: `data: ${data}\n\n` }, body, {
      chunks: 0,
      addition: undefined,
    });
  }
  return stream.usage;
}

test("symptom: a matched usage alias drops Gemini tool-use input reported in a later media frame", () => {
  const frames = [
    { usageMetadata: { promptTokenCount: 10 }, meter: { pages: 1 } },
    { usageMetadata: { toolUsePromptTokenCount: 5, candidatesTokenCount: 3 } },
  ];
  expect(meter(frames, [])).toEqual({ input_tokens: "15", output_tokens: "3" });
  expect(meter(frames, [pagesAlias])).toEqual({
    input_tokens: "15",
    output_tokens: "3",
    pages: "1",
  });
});

test("property: Gemini media input is prompt plus tool use however frames split around a matched alias (seed 20261130)", () => {
  const rng = makeRng(SEED);
  let separated = 0;
  for (let i = 0; i < 500; i++) {
    const prompt = 1 + Math.floor(rng() * 1000);
    const tool = 1 + Math.floor(rng() * 1000);
    const cached = Math.floor(rng() * (prompt + 1));
    const output = Math.floor(rng() * 1000);
    const thoughts = Math.floor(rng() * 1000);
    const pages = 1 + Math.floor(rng() * 50);
    const frames: { usageMetadata: Record<string, number>; meter?: { pages: number } }[] =
      Array.from({ length: 2 + Math.floor(rng() * 4) }, () => ({ usageMetadata: {} }));
    const place = (key: string, value: number) => {
      const at = Math.floor(rng() * frames.length);
      frames[at]!.usageMetadata[key] = value;
      return at;
    };
    const promptAt = place("promptTokenCount", prompt);
    const toolAt = place("toolUsePromptTokenCount", tool);
    const inputAt = Math.max(promptAt, toolAt);
    const cacheFrame = frames[inputAt + Math.floor(rng() * (frames.length - inputAt))]!;
    cacheFrame.usageMetadata.cachedContentTokenCount = cached;
    place("candidatesTokenCount", output);
    place("thoughtsTokenCount", thoughts);
    const aliasAt = Math.floor(rng() * frames.length);
    frames[aliasAt]!.meter = { pages };
    if (Math.min(promptAt, toolAt) <= aliasAt && aliasAt < inputAt) separated++;

    expect(meter(frames, [pagesAlias]), JSON.stringify(frames)).toEqual({
      input_tokens: String(prompt + tool - cached),
      cached_input_tokens: String(cached),
      output_tokens: String(output + thoughts),
      reasoning_tokens: String(thoughts),
      pages: String(pages),
    });
    cacheFrame.usageMetadata.cachedContentTokenCount = prompt + 1;
    expect(() => meter(frames, [pagesAlias])).toThrow(
      expect.objectContaining({
        code: "invalid_upstream_usage",
      }),
    );
  }
  expect(separated).toBeGreaterThan(50);
});

test("symptom: billing images by result entries counts metadata; all eight-slot delivery masks agree with the actual artifacts", () => {
  const provider = getBuiltinProvider("openai")!;
  const nonImages = [
    { revised_prompt: "description" },
    {},
    { b64_json: "" },
    { url: "not an image" },
  ];
  for (let mask = 0; mask < 256; mask++) {
    const delivered = Array.from({ length: 8 }, (_, index) => index).filter(
      (index) => mask & (1 << index),
    );
    const data = Array.from({ length: 8 }, (_, index) =>
      delivered.includes(index)
        ? index % 2 === 0
          ? { url: `https://images.test.invalid/${index}` }
          : { b64_json: btoa("image " + index) }
        : nonImages[index % nonImages.length],
    );
    expect(countImageArtifacts(data), "unary delivery mask " + mask).toBe(delivered.length);
    const stream = createProviderMediaStream(
      "images",
      "openai",
      mergeAdapterOverrides(provider.provider_config, {
        media_stream_image: { event: "image_ready" },
      }),
    );
    for (const image of data.toReversed()) {
      const data = JSON.stringify(image);
      stream.observe({ event: "image_ready", data, id: "", wire: "" }, image, {
        chunks: 0,
        addition: undefined,
      });
    }
    expect(stream.imageCount, "stream delivery mask " + mask).toBe(delivered.length);
  }
});

test("symptom: raw Gemini terminal usage drops a previously reported billable alias", () => {
  for (const pages of [1, 7]) {
    for (const finalAlias of [false, true]) {
      const frames = [
        {
          usageMetadata: { promptTokenCount: 11, toolUsePromptTokenCount: 2 },
          ...(finalAlias ? {} : { meter: { pages } }),
        },
        {
          candidates: [{ finishReason: "STOP" }],
          usageMetadata: { candidatesTokenCount: 3 },
          ...(finalAlias ? { meter: { pages } } : {}),
        },
      ];
      expect(meter(frames, [pagesAlias], "gemini")).toEqual({
        input_tokens: "13",
        output_tokens: "3",
        pages: String(pages),
      });
    }
  }
});
