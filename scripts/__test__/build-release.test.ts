import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  assembleRelease,
  parseValidatedFlavors,
  parseValidatedPlatform,
} from "../build-release.ts";

describe("scripts/build-release validation and cross-platform digest consistency", () => {
  test("validates --platform and --flavors and deduplicates flavor lists", () => {
    expect(parseValidatedPlatform("linux-amd64")).toBe("linux-amd64");
    expect(parseValidatedPlatform("darwin-arm64")).toBe("darwin-arm64");
    expect(() => parseValidatedPlatform("windows-amd64")).toThrow(/Unsupported --platform/);

    expect(parseValidatedFlavors("aot,standard,aot")).toEqual(["aot", "standard"]);
    expect(parseValidatedFlavors("aot")).toEqual(["aot"]);
    expect(() => parseValidatedFlavors("wasm")).toThrow(/Unsupported flavor/);
    expect(() => parseValidatedFlavors(" , ")).toThrow(/at least one flavor/);
  });

  test("rejects assembleRelease when platform partials disagree on component content_digest", async () => {
    const root = await mkdtemp(join(tmpdir(), "stg-assemble-digest-"));
    try {
      const amdDir = join(root, "amd64");
      const armDir = join(root, "arm64");
      const feDir = join(root, "fe");
      const outDir = join(root, "out");
      await Promise.all([
        mkdir(amdDir, { recursive: true }),
        mkdir(armDir, { recursive: true }),
        mkdir(feDir, { recursive: true }),
      ]);

      const dummyAsset = (name: string) => ({ asset: name, sha256: "a".repeat(64), bytes: 10 });
      await writeFile(
        join(amdDir, "partial-linux-amd64.json"),
        JSON.stringify({
          platform: "linux-amd64",
          flavors: ["aot"],
          cli: { aot: dummyAsset("stg-linux-amd64") },
          gateway: {
            content_digest: `sha256:${"1".repeat(64)}`,
            assets: { aot: dummyAsset("gateway-linux-amd64.tar.gz") },
          },
          worker: {
            content_digest: `sha256:${"2".repeat(64)}`,
            assets: { aot: dummyAsset("worker-linux-amd64.tar.gz") },
          },
          "console-api": {
            content_digest: `sha256:${"3".repeat(64)}`,
            assets: { aot: dummyAsset("console-api-linux-amd64.tar.gz") },
          },
        }),
      );
      await writeFile(
        join(armDir, "partial-linux-arm64.json"),
        JSON.stringify({
          platform: "linux-arm64",
          flavors: ["aot"],
          cli: { aot: dummyAsset("stg-linux-arm64") },
          gateway: {
            content_digest: `sha256:${"9".repeat(64)}`,
            assets: { aot: dummyAsset("gateway-linux-arm64.tar.gz") },
          },
          worker: {
            content_digest: `sha256:${"2".repeat(64)}`,
            assets: { aot: dummyAsset("worker-linux-arm64.tar.gz") },
          },
          "console-api": {
            content_digest: `sha256:${"3".repeat(64)}`,
            assets: { aot: dummyAsset("console-api-linux-arm64.tar.gz") },
          },
        }),
      );
      await writeFile(
        join(feDir, "partial-frontends.json"),
        JSON.stringify({
          "front-admin": {
            content_digest: `sha256:${"4".repeat(64)}`,
            asset: "front-admin.tar.gz",
            sha256: "b".repeat(64),
            bytes: 10,
          },
          "front-client": {
            content_digest: `sha256:${"5".repeat(64)}`,
            asset: "front-client.tar.gz",
            sha256: "c".repeat(64),
            bytes: 10,
          },
        }),
      );

      await expect(
        assembleRelease({
          version: "1.0.0",
          outDir,
          inputDirs: [amdDir, armDir, feDir],
          keyId: "stg-test",
        }),
      ).rejects.toThrow(/Cross-platform content_digest mismatch for gateway/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
