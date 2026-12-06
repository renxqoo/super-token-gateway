import { expect, test } from "bun:test";
import { extractUsage, parseProviderJson } from "../../index.ts";

test.each(["audio", "video"] as const)(
  "%s duration snapshots replace milliseconds exactly and retain the other duration",
  (kind) => {
    const sec = kind + "_seconds";
    const ms = kind + "_ms";
    const other = kind === "audio" ? "video" : "audio";
    const previous = extractUsage({ usage: { [ms]: 17, [other + "_ms"]: 73 } }, "openai");
    for (const [literal, milliseconds] of [
      ["0", "0"],
      ["0.001", "1"],
      ["0.125", "125"],
      ["0.999", "999"],
      ["1", "1000"],
      ["1.001", "1001"],
      ["9007199254740.993", "9007199254740993"],
      ["0.0001", null],
      ["0.125000000000000001", null],
    ] as const) {
      const raw = parseProviderJson(`{"usage":{"${sec}":${literal}}}`);
      const expected = {
        [other + "_ms"]: "73",
        [other + "_seconds"]: "0.073",
        [sec]: literal,
        ...(milliseconds === null ? {} : { [ms]: milliseconds }),
      };
      expect(extractUsage(raw, "openai", previous)).toEqual(expected);
      if (milliseconds !== null) {
        expect(
          extractUsage({ usage: { [sec]: literal, [ms]: milliseconds } }, "openai", previous),
        ).toEqual(expected);
        const conflict = { usage: { [sec]: literal, [ms]: String(BigInt(milliseconds) + 1n) } };
        expect(() => extractUsage(conflict, "openai", previous)).toThrow(
          expect.objectContaining({ status: 502, code: "usage_alias_conflict" }),
        );
      }
    }
  },
);
