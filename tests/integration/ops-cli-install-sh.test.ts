import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  detectHostPlatform,
  formatChecksums,
  generateEd25519KeyPair,
  sha256Bytes,
  signChecksums,
} from "@gateway/ops-cli";

describe("scripts/install.sh signature, mirror auth, and anti-replay verification", () => {
  test("symptom: install.sh fails open without STG_RELEASE_PUBLIC_KEY_PEM, leaks GITHUB_TOKEN to --mirror, or accepts replayed versions", async () => {
    const root = await mkdtemp(join(tmpdir(), "stg-install-sh-"));
    const platform = detectHostPlatform();
    const assetName = `stg-${platform}`;
    const binaryPayload =
      '#!/bin/sh\nif [ "$1" = "--version" ]; then echo stg/9.9.9; exit 0; fi\nexit 1\n';
    const manifestJson = `${JSON.stringify({ manifest_version: 1, version: "9.9.9" }, null, 2)}\n`;
    const checksumsText = formatChecksums([
      { filename: "manifest.json", sha256: sha256Bytes(manifestJson) },
      { filename: assetName, sha256: sha256Bytes(binaryPayload) },
    ]);
    const keys = generateEd25519KeyPair();
    const sigText = signChecksums(checksumsText, keys.privateKeyPem, "stg-test-key");

    const replayedManifestJson = `${JSON.stringify({ manifest_version: 1, version: "9.9.8" })}\n`;
    const replayedChecksumsText = formatChecksums([
      { filename: "manifest.json", sha256: sha256Bytes(replayedManifestJson) },
      { filename: assetName, sha256: sha256Bytes(binaryPayload) },
    ]);
    const replayedSigText = signChecksums(
      replayedChecksumsText,
      keys.privateKeyPem,
      "stg-test-key",
    );

    const seenAuthHeaders: Array<string | null> = [];
    const srv = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        seenAuthHeaders.push(req.headers.get("authorization"));
        const p = new URL(req.url).pathname;
        if (p === `/v9.9.9/${assetName}`) return new Response(binaryPayload);
        if (p === "/v9.9.9/manifest.json") return new Response(manifestJson);
        if (p === "/v9.9.9/checksums.txt") return new Response(checksumsText);
        if (p === "/v9.9.9/checksums.sig") return new Response(sigText);
        if (p === `/replay/v9.9.9/${assetName}`) return new Response(binaryPayload);
        if (p === "/replay/v9.9.9/manifest.json") return new Response(replayedManifestJson);
        if (p === "/replay/v9.9.9/checksums.txt") return new Response(replayedChecksumsText);
        if (p === "/replay/v9.9.9/checksums.sig") return new Response(replayedSigText);
        return new Response("Not Found", { status: 404 });
      },
    });

    const installScript = resolve(import.meta.dir, "../../scripts/install.sh");
    const installDir = join(root, "bin");
    try {
      const failOpenProc = Bun.spawn(
        [
          "sh",
          installScript,
          "--version",
          "9.9.9",
          "--mirror",
          `http://127.0.0.1:${srv.port}`,
          "--dir",
          installDir,
        ],
        {
          env: {
            PATH: process.env.PATH ?? "/usr/bin:/bin",
            GITHUB_TOKEN: "ghp_must_not_leak_to_mirror",
            STG_BIN_LINK: join(root, "link", "stg"),
          },
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      const [failErr, failCode] = await Promise.all([
        new Response(failOpenProc.stderr).text(),
        failOpenProc.exited,
      ]);
      expect(failCode).not.toBe(0);
      expect(failErr).toContain("STG_RELEASE_PUBLIC_KEY_PEM");
      expect(seenAuthHeaders.every((h) => h === null)).toBe(true);

      const replayProc = Bun.spawn(
        [
          "sh",
          installScript,
          "--version",
          "9.9.9",
          "--mirror",
          `http://127.0.0.1:${srv.port}/replay`,
          "--dir",
          installDir,
        ],
        {
          env: {
            PATH: process.env.PATH ?? "/usr/bin:/bin",
            STG_RELEASE_PUBLIC_KEY_PEM: keys.publicKeyPem,
            STG_BIN_LINK: join(root, "link", "stg"),
          },
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      const [replayErr, replayCode] = await Promise.all([
        new Response(replayProc.stderr).text(),
        replayProc.exited,
      ]);
      expect(replayCode).not.toBe(0);
      expect(replayErr).toContain("Release version mismatch");

      const okProc = Bun.spawn(
        [
          "sh",
          installScript,
          "--version",
          "9.9.9",
          "--mirror",
          `http://127.0.0.1:${srv.port}`,
          "--dir",
          installDir,
        ],
        {
          env: {
            PATH: process.env.PATH ?? "/usr/bin:/bin",
            GITHUB_TOKEN: "ghp_must_not_leak_to_mirror",
            STG_RELEASE_PUBLIC_KEY_PEM: keys.publicKeyPem,
            STG_BIN_LINK: join(root, "link", "stg"),
          },
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      const [okOut, okErr, okCode] = await Promise.all([
        new Response(okProc.stdout).text(),
        new Response(okProc.stderr).text(),
        okProc.exited,
      ]);
      expect(okCode).toBe(0);
      expect(okErr).toBe("");
      expect(okOut).toContain("Verified Ed25519 signature.");
      expect(okOut).toContain("stg/9.9.9");
      expect(seenAuthHeaders.every((h) => h === null)).toBe(true);
    } finally {
      await srv.stop(true);
      await rm(root, { recursive: true, force: true });
    }
  });
});
