import { expect, test } from "bun:test";
import { usageSchema } from "../index.ts";

test("music evidence preserves exact integer milliseconds and rejects fractional counters", () => {
  expect(usageSchema.parse({ music_ms: "125" })).toEqual({ music_ms: "125" });
  expect(usageSchema.safeParse({ music_ms: "125.5" }).success).toBe(false);
});
