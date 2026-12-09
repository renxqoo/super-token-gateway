import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import { fakeUpstream, makeConfig, db, setup } from "./smart-routing-fixture.ts";

export function registerImageSettlementCases() {
  test.each([
    { count: 1, input: 0, output: 0 },
    { count: 2, input: 10, output: 5 },
    { count: 3, input: 1000, output: 512 },
  ])(
    "image settlement preserves $count delivered units alongside $input input and $output output tokens",
    async ({ count, input, output }) => {
      const up = fakeUpstream("image-metering");
      const runtime = createGatewayRuntime({ config: makeConfig(), db, wasmExecutor: null });
      try {
        await runtime.start();
        const { images, charges, holdsByState, resolveUnknownHolds } = await setup(runtime, [up], {
          operation: "images",
          adapterOverrides: { usage_aliases: [{ target: "images", source_path: "meter.images" }] },
        });
        const usage = { input_tokens: input, output_tokens: output };
        up.set({
          unaryBody: {
            data: Array.from({ length: count }, (_, index) =>
              index % 2 === 0
                ? { b64_json: Buffer.from(`image-${index}`).toString("base64") }
                : { url: `https://provider.test/${index}.png` },
            ),
            usage,
          },
        });
        const unary = await images(3, false);
        const body = (await unary.json()) as { data: unknown[] };
        expect(unary.status, JSON.stringify(body)).toBe(200);
        expect(body.data).toHaveLength(count);
        expect(await charges()).toEqual({ n: 1, u: 1, atoms: String(count * 5) });

        up.set({
          streamFrames:
            'data: {"type":"image_generation.partial_image","b64_json":"YWJj"}\n\n' +
            `data: ${JSON.stringify({ type: "image_generation.completed", b64_json: "ZGVm", usage })}\n\n`,
        });
        const streamed = await images(1, true);
        expect(streamed.status).toBe(200);
        expect(await streamed.text()).toContain('"type":"image_generation.completed"');
        expect(await charges()).toEqual({ n: 2, u: 2, atoms: String((count + 1) * 5) });

        up.set({ unaryBody: { data: [{ b64_json: "YWJj" }, { b64_json: "ZGVm" }] } });
        const excess = await images(1, false);
        expect(excess.status).toBe(502);
        expect(await excess.json()).toMatchObject({ error: { code: "invalid_upstream_usage" } });

        up.set({ unaryBody: { data: [{ b64_json: "  " }], meter: { images: 1 } } });
        const conflicting = await images(1, false);
        expect(conflicting.status).toBe(502);
        expect(await conflicting.json()).toMatchObject({ error: { code: "usage_alias_conflict" } });

        const repeatedFrame = 'data: {"type":"image_generation.completed","b64_json":"ZGVm"}\n\n';
        up.set({ streamFrames: repeatedFrame.repeat(2) });
        const repeated = await images(2, true);
        const repeatedWire = await repeated.text();
        expect(repeatedWire).toContain("invalid_upstream_usage");
        expect(repeatedWire).not.toContain("image_generation.completed");

        up.set({
          streamFrames:
            'data: {"type":"image_generation.completed","usage":{"input_tokens":10,"output_tokens":5}}\n\n',
        });
        const unmetered = await images(1, true);
        const wire = await unmetered.text();
        expect(wire).toContain("invalid_upstream_usage");
        expect(wire).not.toContain("image_generation.completed");
        expect(await charges()).toEqual({ n: 2, u: 2, atoms: String((count + 1) * 5) });
        expect(await holdsByState()).toEqual({ SETTLED: 2, UNKNOWN: 4 });
        await resolveUnknownHolds();
      } finally {
        await runtime.close();
        await up.server.stop(true);
      }
    },
  );
}
