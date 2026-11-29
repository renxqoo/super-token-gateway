import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

test("tokenizer shadow joins deltas, reports exact comparisons only for complete samples, and validates route identity", async () => {
  const directory = await mkdtemp(join(tmpdir(), "stg-tokenizer-shadow-"));
  const python = process.env.LITELLM_PYTHON ?? "python3";
  try {
    const version = Bun.spawnSync([
      python,
      "-c",
      "import tokenizers; print(tokenizers.__version__)",
    ]);
    expect(version.exitCode, version.stderr.toString()).toBe(0);
    const asset = JSON.stringify({
      version: "1.0",
      truncation: null,
      padding: null,
      added_tokens: [],
      normalizer: null,
      pre_tokenizer: { type: "Whitespace" },
      post_processor: null,
      decoder: null,
      model: { type: "WordLevel", vocab: { "[UNK]": 0, hello: 1, world: 2 }, unk_token: "[UNK]" },
    });
    await Bun.write(join(directory, "tokenizer.json"), asset);
    const identity = {
      provider: "fixture-provider",
      upstream_model: "fixture-model",
      model_revision: "1",
      protocol: "chat",
      template_version: "1",
    };
    const profile = join(directory, "profile.json");
    await Bun.write(
      profile,
      JSON.stringify({
        ...identity,
        engine: "tokenizers",
        engine_version: version.stdout.toString().trim(),
        artifact: "tokenizer.json",
        sha256: new Bun.CryptoHasher("sha256").update(asset).digest("hex"),
      }),
    );
    const sample = {
      ...identity,
      sample_id: "fixture-1",
      scope: "completed",
      rendered_input: "hello world",
      output_sequences: [["hel", "lo world"]],
      provider_usage: { input_tokens: 3, output_tokens: 2 },
    };
    const run = (...samples: unknown[]) =>
      Bun.spawnSync(
        [
          python,
          fileURLToPath(
            new URL("../../../../scripts/calibrate-stream-tokenizer.py", import.meta.url),
          ),
          "--profile",
          profile,
        ],
        { stdin: new Blob([samples.map((entry) => JSON.stringify(entry)).join("\n")]) },
      );
    const result = run(sample, { ...sample, scope: "cancelled", sample_id: "fixture-2" });
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    expect(result.stdout.toString()).not.toContain("hello");
    const [complete, cancelled] = result.stdout
      .toString()
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(complete).toMatchObject({
      observed_estimate: { input_tokens: 2, output_tokens: 2 },
      error: { input_tokens: -1, output_tokens: 0 },
    });
    expect(cancelled).toMatchObject({ observed_estimate: { output_tokens: 2 }, error: {} });
    expect(run({ ...sample, model_revision: "2" }).exitCode).toBe(2);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
