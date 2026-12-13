import { test, expect } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import {
  db,
  fakeUpstream,
  internalCall,
  makeConfig,
  registerRoutingFixture,
  setup,
} from "./smart-routing-fixture.ts";

registerRoutingFixture();
const items = [
  { type: "message", role: "assistant", content: [{ type: "output_text", text: "ok" }] },
];
const delta = (text: string) => ({
  type: "response.output_text.delta",
  output_index: 0,
  content_index: 0,
  delta: text,
});
const middle = (usage: object) => ({ type: "response.in_progress", response: { usage } });
const final = (status: string, usage?: object, total?: number, billing?: object) => ({
  type: "response.completed",
  usage: total === undefined ? undefined : { total_tokens: total },
  response: { status, output: items, usage },
  billing,
});

const base = { input_tokens: 10, output_tokens: 2, total_tokens: 12 };

test.each([
  ...["a", "你好", "🌍"].map((text) => ({
    name: "snapshot-only text with zero output " + text,
    text: "",
    usage: undefined,
    frames: [
      {
        type: "response.completed",
        response: {
          status: "completed",
          output: [
            { type: "message", role: "assistant", content: [{ type: "output_text", text }] },
          ],
          usage: { input_tokens: 10, output_tokens: 0, total_tokens: 10 },
        },
      },
    ],
    error: "usage_alias_conflict",
  })),
  { name: "complete native counts", frames: [final("completed", base, 12)], usage: [10, 2] },
  {
    name: "inconsistent totals",
    frames: [final("completed", base, 15)],
    error: "usage_alias_conflict",
  },
  { name: "failed status", frames: [final("failed", base, 12)], error: "upstream_error" },
  {
    name: "cancelled status",
    frames: [final("cancelled", base, 12)],
    error: "upstream_error",
  },
  {
    name: "trailing content",
    frames: [final("completed", base, 12), delta("late")],
    error: "unexpected_trailing_event",
  },
  {
    name: "only provisional output",
    frames: [middle(base), final("completed")],
    error: "invalid_upstream_usage",
  },
  {
    name: "bare sentinel",
    frames: [middle(base), "[DONE]"],
    error: '"code":"invalid_upstream","message":"Unexpected terminal sentinel"',
  },
  {
    name: "zero final output after visible text",
    frames: [final("completed", { input_tokens: 10, output_tokens: 0, total_tokens: 10 }, 10)],
    error: "usage_alias_conflict",
  },
  {
    name: "final output from alias",
    frames: [
      middle(base),
      final("completed", { input_tokens: 10, total_tokens: 15 }, 15, { output: 5 }),
    ],
    usage: [10, 5],
  },
  {
    name: "final input from alias",
    frames: [
      middle({ input_tokens: 8, output_tokens: 0, total_tokens: 8 }),
      final("completed", { output_tokens: 2, total_tokens: 12 }, 12, { input: 10 }),
    ],
    usage: [10, 2],
  },
  {
    name: "zero final output with no visible text",
    text: "",
    frames: [
      {
        type: "response.completed",
        response: {
          status: "completed",
          output: [],
          usage: { input_tokens: 10, output_tokens: 0, total_tokens: 10 },
        },
      },
    ],
    usage: [10, 0],
  },
  {
    name: "inconsistent alias and native output",
    frames: [middle(base), final("completed", base, 12, { output: 5 })],
    error: "usage_alias_conflict",
  },
])(
  "symptom: Responses passthrough mishandles settlement evidence with $name",
  async ({ frames, usage, error, text }) => {
    const wire = [...(text === "" ? [] : [delta("ok")]), ...frames]
      .map(
        (frame) => "data: " + (typeof frame === "string" ? frame : JSON.stringify(frame)) + "\n\n",
      )
      .join("");
    const upstream = fakeUpstream("terminal-meter", { streamFrames: wire });
    const runtime = createGatewayRuntime({
      config: makeConfig({ streamEstimatedSettlement: false }),
      db,
      wasmExecutor: null,
    });
    try {
      await runtime.start();
      const plugin = await internalCall(runtime.internalApp, "PUT", "/internal/v1/plugins", {
        name: "review-" + crypto.randomUUID(),
        version: "1",
        capability: "PROVIDER",
        kind: "DECLARATIVE",
        provider_config: {
          base_dialect: "passthrough",
          usage_dialect: "openai",
          auth: { scheme: "none" },
          endpoints: { responses: { path: "/v1/responses" } },
          media_stream_terminal: { path: "type", equals: "response.completed" },
          usage_aliases: [
            { target: "input_tokens", source_path: "billing.input" },
            { target: "output_tokens", source_path: "billing.output" },
          ],
        },
      });
      expect(plugin.status, JSON.stringify(plugin.data)).toBe(200);
      const release = await internalCall(
        runtime.internalApp,
        "POST",
        "/internal/v1/plugin-releases",
        {
          id: crypto.randomUUID(),
          expected_epoch: runtime.snapshot.get().epoch,
          targets: [{ plugin_id: plugin.data.id }],
        },
      );
      expect(release.status, JSON.stringify(release.data)).toBe(200);
      const ceilings = { input_tokens: "400", output_tokens: "100" };
      const num = (n: number) => ({ numerator: String(n), denominator: "1" });
      const { key, model, billingAccountId, holdsByState } = await setup(runtime, [upstream], {
        adapterVersionId: String(plugin.data.id),
        operation: "responses",
        prices: {
          customer: { rates: { input_tokens: num(7), output_tokens: num(13) }, ceilings },
          supplier: { rates: { input_tokens: num(3), output_tokens: num(5) }, ceilings },
        },
      });
      const response = await runtime.publicApp.fetch(
        new Request("http://gateway.local/v1/responses", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: "Bearer " + key },
          body: JSON.stringify({ model, input: "Hi", stream: true, max_output_tokens: 20 }),
        }),
      );
      const body = await response.text();
      const rows =
        await db`SELECT usage, customer_atoms::text, supplier_cost_atoms::text FROM public.billing_charges WHERE billing_account_id = ${billingAccountId}`;
      const holds = await holdsByState();
      if (usage) expect(body).toContain("response.completed");
      else {
        expect(body).not.toContain("response.completed");
        expect(body).not.toContain('"delta":"late"');
        expect(body).toContain(error);
      }
      if (usage && text === "") {
        expect(holds).toEqual({ UNKNOWN: 1 });
        expect([...rows]).toEqual([]);
        const [review] =
          await db`SELECT delivery_review, supplier_holds->0->'resolution' AS resolution FROM public.billing_holds WHERE billing_account_id = ${billingAccountId}`;
        expect(review).toMatchObject({
          delivery_review: {
            reason: "NO_OUTPUT",
            usage: { input_tokens: String(usage[0]), output_tokens: "0" },
          },
          resolution: { supplier_cost_atoms: String(usage[0]! * 3) },
        });
        return;
      }
      expect(holds).toEqual(usage ? { SETTLED: 1 } : { UNKNOWN: 1 });
      expect([...rows]).toEqual(
        usage
          ? [
              {
                usage: { input_tokens: String(usage[0]), output_tokens: String(usage[1]) },
                customer_atoms: String(usage[0]! * 7 + usage[1]! * 13),
                supplier_cost_atoms: String(usage[0]! * 3 + usage[1]! * 5),
              },
            ]
          : [],
      );
    } finally {
      await runtime.close();
      await upstream.server.stop(true);
    }
  },
);
