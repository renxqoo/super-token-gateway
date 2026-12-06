import { expect, test } from "bun:test";
import { parseProviderJson } from "../protocol/json.ts";
import { applyResponseTransforms, extractUsageAliases } from "../provider/declarative.ts";

test("provider response transforms remove vendor metadata while preserving completion content", () => {
  const respOut = applyResponseTransforms(
    { choices: [{ message: { content: "hi" } }], vendor_meta: "secret" },
    [
      { op: "drop", path: "vendor_meta" },
      { op: "set_default", path: "object", value: "chat.completion" },
    ],
  );
  expect(respOut).toEqual({
    choices: [{ message: { content: "hi" } }],
    object: "chat.completion",
  });
});

test.each([
  ["0.123456789012345678", "0.123456789012345677"],
  ["1.000000000000000001", "1.000000000000000002"],
  ["9007199254740992.1", "9007199254740992.2"],
])("renamed provider durations %s and %s remain distinct at billing precision", (audio, video) => {
  const raw = parseProviderJson(`{"vendor":{"duration":${audio}},"video":${video}}`) as Record<
    string,
    unknown
  >;
  const sources = [
    { target: "audio_seconds", source_path: "vendor.duration" },
    { target: "video_seconds", source_path: "video" },
  ] as const;
  const destinations = [
    { target: "audio_seconds", source_path: "usage.duration" },
    { target: "video_seconds", source_path: "usage.media.video" },
  ] as const;
  for (const viaIntermediate of [false, true]) {
    const adapted = applyResponseTransforms(raw, [
      ...(viaIntermediate
        ? [{ op: "rename" as const, from: "vendor.duration", to: "seconds" }]
        : []),
      { op: "rename", from: viaIntermediate ? "seconds" : "vendor.duration", to: "usage.duration" },
      { op: "rename", from: "video", to: "usage.media.video" },
    ]);
    expect(extractUsageAliases(adapted, destinations)).toEqual({
      audio_seconds: audio,
      video_seconds: video,
    });
    expect(extractUsageAliases(adapted, sources)).toBeNull();
  }
});
