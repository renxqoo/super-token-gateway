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

test.each([1, 2, 3])(
  "reported image count %i is chargeable only with matching delivered artifacts",
  async (reported) => {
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
      const terminal = `event: render_finished\ndata: {"meter":{"images":${reported}}}\n\n`;
      const emit = (count: number) =>
        Array.from(
          { length: count },
          (_, i) =>
            `event: image_ready\ndata: {"b64_json":"${Buffer.from("image-" + i).toString("base64")}"}\n\n`,
        ).join("") + terminal;
      upstream.set({ streamFrames: emit(reported) });
      const control = await images(reported, true);
      expect(control.status).toBe(200);
      expect(await control.text()).toBe(emit(reported));
      expect(await charges()).toEqual({ n: 1, u: 1, atoms: String(5 * reported) });
      upstream.set({ streamFrames: emit(reported - 1) });
      const failed = await images(reported, true);
      const wire = await failed.text();
      expect(wire).toContain("usage_alias_conflict");
      expect(wire).not.toContain(terminal);
      expect(await charges()).toEqual({ n: 1, u: 1, atoms: String(5 * reported) });
      await resolveUnknownHolds();
    } finally {
      await runtime.close();
      await upstream.server.stop(true);
    }
  },
);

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
    let count = 0;
    let total = 0;
    for (const symbols of [["A"], ["B", "C"], ["A", "B", "C"], ["C", "A", "B"]]) {
      const frames = symbols.map(
        (value, index) =>
          'event: image_ready\ndata: {"b64_json":"' + value.repeat(750_000 + 4 * index) + '"}\n\n',
      );
      const expected = frames.join("") + "event: render_finished\n\n";
      upstream.set({ streamFrames: expected });
      const response = await images(symbols.length, true);
      expect(response.status).toBe(200);
      expect((await response.text()) === expected, symbols.join("")).toBe(true);
      count++;
      total += 5 * symbols.length;
      expect(await charges()).toEqual({ n: count, u: count, atoms: String(total) });
    }
  } finally {
    await runtime.close();
    await upstream.server.stop(true);
  }
});
