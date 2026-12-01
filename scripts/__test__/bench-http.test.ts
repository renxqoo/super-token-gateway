import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "bun:test";
import { Agent } from "node:http";
import { encodeSSE } from "@gateway/protocol";
import { stageBenchmarkDistribution, postJsonKeepAlive } from "../bench-http.ts";

test.each([
  {
    name: "rejects correct output split across SSE events",
    parts: ["fixture ********", "*********"],
    ok: true,
  },
  {
    name: "accepts a missed rewrite split across SSE events",
    parts: ["fixture ***************** fixture alice@", "example.com"],
    ok: false,
  },
])("symptom: benchmark $name", async ({ parts, ok }) => {
  const agent = new Agent({ keepAlive: true });
  const wire = Buffer.concat([
    ...parts.map((content) => encodeSSE({ choices: [{ delta: { content } }] })),
    encodeSSE("[DONE]"),
  ]);
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response(wire, { headers: { "content-type": "text/event-stream" } }),
  });
  try {
    expect(
      await postJsonKeepAlive(
        agent,
        server.port!,
        "fixture-key",
        Buffer.from("{}"),
        true,
        "fixture *****************",
      ),
    ).toEqual({ ok, status: 200 });
  } finally {
    agent.destroy();
    await server.stop(true);
  }
});

test.each([
  {
    name: "accepts an extra unary choice",
    stream: false,
    body: JSON.stringify({
      choices: [{ message: { content: "fixture safe" } }, { message: { content: "extra" } }],
    }),
  },
  {
    name: "accepts unredacted fixture text in a reasoning delta",
    stream: true,
    body: Buffer.concat([
      encodeSSE({ choices: [{ delta: { content: "fixture safe" } }] }),
      encodeSSE({ choices: [{ delta: { reasoning_content: "alice@example.com" } }] }),
      encodeSSE("[DONE]"),
    ]),
  },
])("symptom: benchmark $name", async ({ stream, body }) => {
  const agent = new Agent({ keepAlive: true });
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(body) });
  try {
    expect(
      await postJsonKeepAlive(
        agent,
        server.port!,
        "fixture-key",
        Buffer.from("{}"),
        stream,
        "fixture safe",
      ),
    ).toEqual({ ok: false, status: 200 });
  } finally {
    agent.destroy();
    await server.stop(true);
  }
});

test("property: benchmark output belongs to a single choice under every two-frame partition", async () => {
  const message = "one result";
  let output = Buffer.alloc(0);
  const agent = new Agent({ keepAlive: true });
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(output) });
  try {
    for (const index of [undefined, 0, 1, 3]) {
      output = Buffer.from(JSON.stringify({ choices: [{ index, message: { content: message } }] }));
      const result = await postJsonKeepAlive(
        agent,
        server.port!,
        "fixture",
        Buffer.from("{}"),
        false,
        message,
      );
      expect(result, `unary index=${index}`).toEqual({
        ok: index === undefined || index === 0,
        status: 200,
      });
    }
    for (let split = 0; split <= message.length; split++) {
      for (const index of [0, 1, 3]) {
        output = Buffer.concat([
          encodeSSE({ choices: [{ index: 0, delta: { content: message.slice(0, split) } }] }),
          encodeSSE({ choices: [{ index, delta: { content: message.slice(split) } }] }),
          encodeSSE("[DONE]"),
        ]);
        const result = await postJsonKeepAlive(
          agent,
          server.port!,
          "fixture",
          Buffer.from("{}"),
          true,
          message,
        );
        expect(result, `split=${split} index=${index}`).toEqual({ ok: index === 0, status: 200 });
      }
    }
  } finally {
    agent.destroy();
    await server.stop(true);
  }
});

test("benchmark reports retain each staged manifest's byte identity across source rebuilds", async () => {
  const root = await mkdtemp(join(tmpdir(), "bench-manifests-"));
  const source = join(root, "source");
  try {
    await mkdir(source);
    const stages = [];
    for (const [i, manifest] of [
      '{"outputs":[]}',
      '{ "outputs": [] }\n',
      '{"build":"模型"}',
    ].entries()) {
      await writeFile(join(source, "manifest.json"), manifest);
      const dir = join(root, String(i));
      const digest = await stageBenchmarkDistribution(source, dir);
      stages.push({ dir, digest, manifest });
    }
    await rm(join(source, "manifest.json"));
    expect(await stageBenchmarkDistribution(source, join(root, "missing"))).toBe("unknown");
    for (const { dir, digest, manifest } of stages) {
      expect(await readFile(join(dir, "dist", "manifest.json"), "utf8")).toBe(manifest);
      const expected = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(manifest));
      expect(digest).toBe(Buffer.from(expected).toString("hex"));
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
