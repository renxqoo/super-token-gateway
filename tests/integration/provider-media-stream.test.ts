import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import {
  db,
  fakeUpstream,
  makeConfig,
  registerRoutingFixture,
  setup,
} from "./smart-routing-fixture.ts";

registerRoutingFixture();

test("symptom: configured image streams charge for reported images without any matching artifact", async () => {
  const upstream = fakeUpstream("missing-image");
  const runtime = createGatewayRuntime({ config: makeConfig(), db, wasmExecutor: null });
  try {
    await runtime.start();
    const { images, charges, resolveUnknownHolds } = await setup(runtime, [upstream], {
      operation: "images",
      adapterOverrides: {
        media_stream_image: { event: "image_ready" },
        media_stream_terminal: { event: "render_finished" },
        usage_aliases: [{ target: "images", source_path: "meter.images" }],
      },
    });
    const terminal = 'event: render_finished\ndata: {"meter":{"images":1}}\n\n';
    upstream.set({ streamFrames: terminal });
    const failed = await images(1, true);
    const wire = await failed.text();
    expect(wire).toContain("usage_alias_conflict");
    expect(wire).not.toContain(terminal);
    expect(await charges()).toEqual({ n: 0, u: 0, atoms: "0" });
    await resolveUnknownHolds();
  } finally {
    await runtime.close();
    await upstream.server.stop(true);
  }
});

test("symptom: the terminal-frame budget rejects authorized multi-image results within the body limit", async () => {
  const upstream = fakeUpstream("multi-image");
  const runtime = createGatewayRuntime({
    config: makeConfig({ maxBodyBytes: 4 * 1024 * 1024 }),
    db,
    wasmExecutor: null,
  });
  try {
    await runtime.start();
    const { images, charges } = await setup(runtime, [upstream], {
      operation: "images",
      adapterOverrides: {
        media_stream_image: { event: "image_ready" },
        media_stream_terminal: { event: "render_finished" },
      },
    });
    const frames = ["A", "B", "C"].map(
      (value) => 'event: image_ready\ndata: {"b64_json":"' + value.repeat(750_000) + '"}\n\n',
    );
    const terminal = "event: render_finished\n\n";
    upstream.set({ streamFrames: frames.join("") + terminal });
    const response = await images(3, true);
    const delivered = await response.text();
    expect(delivered.length).toBe(
      frames.reduce((size, frame) => size + frame.length, terminal.length),
    );
    expect(delivered.endsWith(terminal)).toBe(true);
    expect(await charges()).toEqual({ n: 1, u: 1, atoms: "15" });
  } finally {
    await runtime.close();
    await upstream.server.stop(true);
  }
});
