import { expect, test } from "bun:test";
import { upsertPluginSchema } from "../internal-plugin-schemas.ts";

function parse(config: Record<string, unknown>) {
  return upsertPluginSchema.safeParse({
    name: "review",
    version: "1.0.0",
    kind: "WEBHOOK",
    webhook_config: { url: "https://review.example/check", ...config },
  });
}

test.each([
  { limit: { max_buffer_bytes: 64 }, largest: 32 },
  { limit: { max_buffer_bytes: 65 }, largest: 32 },
  { limit: {}, largest: 2048 },
  { limit: { max_buffer_bytes: 16384 }, largest: 8192 },
])("a webhook overlap may use half of its window and no more ($limit)", ({ limit, largest }) => {
  const accepted = parse({ ...limit, overlap_bytes: largest });
  expect(accepted.success).toBe(true);
  expect(accepted.data?.webhook_config?.overlap_bytes).toBe(largest);
  const rejected = parse({ ...limit, overlap_bytes: largest + 1 });
  expect(rejected.success).toBe(false);
  expect(rejected.error?.issues.map(({ path }) => path.join("."))).toContain(
    "webhook_config.overlap_bytes",
  );
});

test("a webhook overlap is rejected only when the stream is released before review", () => {
  expect(parse({ overlap_bytes: 16 }).success).toBe(true);
  expect(parse({ overlap_bytes: 16, stream_mode: "HOLD_UNTIL_APPROVED" }).success).toBe(true);
  expect(parse({ overlap_bytes: 0, stream_mode: "STREAM_AND_CUTOFF" }).success).toBe(true);
  const rejected = parse({ overlap_bytes: 16, stream_mode: "STREAM_AND_CUTOFF" });
  expect(rejected.success).toBe(false);
  expect(rejected.error?.issues.map(({ path }) => path.join("."))).toEqual([
    "webhook_config.overlap_bytes",
  ]);
});
