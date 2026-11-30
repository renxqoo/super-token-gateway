import { expect, test } from "bun:test";
import { Agent } from "node:http";
import { encodeSSE } from "@gateway/protocol";
import { postJsonKeepAlive } from "../bench-http.ts";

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
