import { expect, spyOn, test } from "bun:test";
import { generateKeyPairSync, sign } from "node:crypto";
import { createTokenizerBoundStore, type createLedgerQueries } from "@gateway/ledger";
import { loadConfigFromEnv, type GatewayConfig } from "@gateway/gateway";
import { resolveWasmtimeLibraryPath } from "@gateway/plugin-engine";
import { waitFor } from "./adversarial-billing-fixture.ts";
import { withBuiltinProviderFixture } from "./gateway-builtin-provider-fixture.ts";
import {
  db,
  internalCall,
  publishPlugins,
  registerGatewayFixture,
  textSample,
} from "./gateway-fixture.ts";
import { buildRealMatchWasm } from "./gateway-wasm-fixture.ts";

registerGatewayFixture();
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const signingKey = publicKey.export({ format: "pem", type: "spki" }).toString();

function configuredBounds(records: unknown) {
  return loadConfigFromEnv(
    {
      GATEWAY_MODE: "gateway",
      DATABASE_URL: "postgres://fixture@127.0.0.1:1/fixture",
      INTERNAL_AUTH_FILE: new URL("../fixtures/internal-auth.json", import.meta.url).pathname,
      KEY_PEPPER: "fixture-key-pepper",
      ENCRYPTION_KEY: "00".repeat(32),
      PLUGIN_SIGNING_PUBLIC_KEY_PEM: signingKey,
      TOKENIZER_RESERVATION_BOUNDS: JSON.stringify(records),
    },
    [],
  ).tokenizerReservationBounds!;
}

type Bound = NonNullable<GatewayConfig["tokenizerReservationBounds"]>[number];
type Probe = (options?: {
  stream?: boolean;
  omitDone?: boolean;
  duplicateChoice?: boolean;
  interimUsage?: Record<string, unknown>;
  payload?: Record<string, unknown>;
  usage?: Record<string, unknown>;
}) => Promise<{
  response: Response;
  id: string;
  requests: readonly { body: Record<string, unknown> }[];
  details: Record<string, unknown>;
  bill: Awaited<ReturnType<ReturnType<typeof createLedgerQueries>["getRequestBilling"]>>;
}>;

async function withMeter(
  mode: "shadow" | "billing",
  run: (probe: Probe, bounds: Bound[]) => Promise<void>,
  clamp?: "counted" | "count_lost",
  review = false,
) {
  const bounds: Bound[] = [];
  await withBuiltinProviderFixture(
    async ({ runtime, addModel, key, addKey, requests }) => {
      const apiKey = clamp ? await addKey({ spend_limit_atoms: "45" }) : key;
      const model = "tokenizer-validation-" + mode + "-" + crypto.randomUUID().slice(0, 8);
      const wasm = buildRealMatchWasm(
        ["count_tokens"],
        clamp === "count_lost"
          ? String.raw`max_tokens\":88`
          : mode === "billing"
            ? "Test"
            : "hello",
        { input_tokens: 12, output_tokens: 6 },
        mode === "billing" ? { output_tokens: 6 } : { input_tokens: 12, output_tokens: 1 },
      );
      const digest = new Bun.CryptoHasher("sha256").update(wasm).digest("hex");
      const template = "a".repeat(64);
      const plugin = await internalCall(runtime.internalApp, "PUT", "/internal/v1/plugins", {
        name: model,
        version: "1",
        capability: "TOKENIZER",
        kind: "WASM",
        wasm_bytes_base64: Buffer.from(wasm).toString("base64"),
        signature: sign(null, Buffer.from(digest), privateKey).toString("base64"),
        manifest: {
          tokenizer: {
            provider: "openai",
            upstream_model: model,
            protocol: "chat",
            model_revision: "v1",
            template_sha256: template,
          },
        },
      });
      expect(plugin.status, JSON.stringify(plugin.data)).toBe(200);
      const id = String(plugin.data.id);
      await publishPlugins(runtime, [
        [
          id,
          {
            tokenizer: ["completed", "interrupted"].map((scope) => ({
              scope,
              request: '{"max_tokens":88,"messages":[{"role":"user","content":"Test"}]}',
              input_tokens: 12,
              output_tokens: 6,
              output_sequences: [{ kind: "text", index: 0, part: 0, text: "hello" }],
            })),
          },
        ],
      ]);
      let reviewPluginId: string | undefined;
      if (review) {
        const code = buildRealMatchWasm(["on_stream_end"], "hello", {
          action: "BLOCK",
          rule_code: "blocked_reply",
        });
        const hash = new Bun.CryptoHasher("sha256").update(code).digest("hex");
        const block = await internalCall(runtime.internalApp, "PUT", "/internal/v1/plugins", {
          name: "response-review",
          version: "1",
          kind: "WASM",
          wasm_bytes_base64: Buffer.from(code).toString("base64"),
          signature: sign(null, Buffer.from(hash), privateKey).toString("base64"),
          manifest: { hooks: ["on_stream_end"], window_bytes: 16 },
        });
        expect(block.status, JSON.stringify(block.data)).toBe(200);
        reviewPluginId = String(block.data.id);
        await publishPlugins(runtime, [[reviewPluginId, textSample]]);
      }
      let usage: Record<string, unknown> = {};
      let duplicate = false;
      let omitDone = false;
      let interim: Record<string, unknown> | undefined;
      await addModel(model, [
        {
          provider: "openai",
          upstreamModel: model,
          scenario: {},
          ...(reviewPluginId && { reviewPluginId }),
          adapterOverrides: { tokenizer: { plugin_id: id, mode } },
          respond: (_, body) => {
            const message = { role: "assistant", content: "hello" };
            if (!body.stream)
              return Response.json({
                model,
                choices: [{ index: 0, message, finish_reason: "stop" }],
                usage,
              });
            const frames = [
              {
                ...(interim && { usage: interim }),
                choices: duplicate
                  ? [
                      {
                        index: 0,
                        delta: { role: "assistant", content: "h" },
                        finish_reason: null,
                      },
                      { index: 0, delta: { content: "el" }, finish_reason: null },
                    ]
                  : [
                      {
                        index: 0,
                        delta: { role: "assistant", content: "hel" },
                        finish_reason: null,
                      },
                    ],
              },
              { choices: [{ index: 0, delta: { content: "lo" }, finish_reason: "stop" }] },
              { choices: [], usage },
            ];
            return new Response(
              frames
                .map((frame) => "data: " + JSON.stringify({ model, ...frame }) + "\n\n")
                .join("") + (omitDone ? "" : "data: [DONE]\n\n"),
              { headers: { "content-type": "text/event-stream" } },
            );
          },
        },
      ]);
      const snap = runtime.snapshot.get();
      const route = snap.routesByModel.get(model)![0]!;
      const channel = snap.channels.get(route.channel_id)!;
      bounds.push(
        ...configuredBounds([
          {
            routeId: route.id,
            channelId: channel.id,
            channelRevision: channel.config_revision,
            connectionRevision: channel.connection_revision,
            adapterVersionId: channel.adapter_version_id,
            upstreamModel: model,
            provider: "openai",
            pluginId: id,
            digest,
            modelRevision: "v1",
            templateSha256: template,
            maxExtraTokens: 3,
          },
        ]),
      );
      await run(async (options = {}) => {
        duplicate = options.duplicateChoice === true;
        omitDone = options.omitDone === true;
        interim = options.interimUsage;
        usage = options.usage ?? {
          prompt_tokens: 10,
          prompt_tokens_details: { cached_tokens: 4 },
          completion_tokens: 2,
        };
        const response = await runtime.publicApp.fetch(
          new Request("http://gateway.local/v1/chat/completions", {
            method: "POST",
            headers: { authorization: "Bearer " + apiKey, "content-type": "application/json" },
            body: JSON.stringify({
              model,
              messages: [{ role: "user", content: "Test" }],
              max_tokens: 8,
              stream: options.stream ?? false,
              ...options.payload,
            }),
          }),
        );
        await response.clone().text();
        const requestId = response.headers.get("x-request-id")!;
        const bill = await runtime.queries.getRequestBilling(requestId);
        const [attempt] =
          await db`SELECT details FROM public.inference_attempt_diagnostics WHERE request_id = ${requestId}`;
        return { response, id: requestId, details: attempt?.details, bill, requests };
      }, bounds);
    },
    {
      ...(clamp && { minClampedOutputTokens: 1 }),
      wasmLibPath: resolveWasmtimeLibraryPath()!,
      accessLog: mode === "shadow",
      streamEstimatedSettlement: mode === "billing",
      tokenizerReservationBounds: bounds,
      pluginSigningPublicKeyPem: signingKey,
    },
  );
}

test("signed final request upper bound lowers both holds without changing the reported cache split or charge", async () => {
  await withMeter("billing", async (probe, bounds) => {
    const { response, bill, details } = await probe();
    expect(response.status, await response.text()).toBe(200);
    expect(bill.hold).toMatchObject({ heldAtoms: "54", supplierHolds: [{ held_atoms: "54" }] });
    expect(bill.charge).toMatchObject({
      customerAtoms: "22",
      supplierCostAtoms: "22",
      usage: { input_tokens: "6", cached_input_tokens: "4", output_tokens: "2" },
    });
    expect(details).toMatchObject({
      input_reservation: {
        context_input_tokens: 12,
        tokenizer_bound: { tokens: 15, max_extra_tokens: 3 },
      },
      reservation_policy: {
        customer_quote: { text_input_source: "tokenizer" },
        supplier_quote: { text_input_source: "tokenizer" },
      },
    });
    const original = bounds[0]!;
    expect(() => configuredBounds([original, original])).toThrow("unique route IDs");
    expect(() => configuredBounds([{ ...original, maxExtraTokens: -1 }])).toThrow(
      "TOKENIZER_RESERVATION_BOUNDS",
    );
    bounds.length = 0;
    const baseline = await probe();
    expect(BigInt(baseline.bill.hold!.heldAtoms)).toBeGreaterThan(54n);
    const changes = {
      routeId: crypto.randomUUID(),
      channelId: crypto.randomUUID(),
      channelRevision: original.channelRevision + 1,
      connectionRevision: original.connectionRevision + 1,
      adapterVersionId: original.adapterVersionId + "-changed",
      upstreamModel: original.upstreamModel + "-changed",
      provider: "other",
      pluginId: crypto.randomUUID(),
      digest: "c".repeat(64),
      modelRevision: "v2",
      templateSha256: "b".repeat(64),
    } satisfies Omit<Bound, "maxExtraTokens">;
    for (const [field, value] of Object.entries(changes)) {
      bounds[0] = { ...original, [field]: value };
      const mismatch = await probe();
      expect(mismatch.bill.hold!.heldAtoms, field).toBe(baseline.bill.hold!.heldAtoms);
      expect(mismatch.bill.hold!.supplierHolds[0]?.held_atoms, field).toBe(
        baseline.bill.hold!.supplierHolds[0]?.held_atoms,
      );
      expect(mismatch.bill.charge, field).toMatchObject({
        customerAtoms: "22",
        supplierCostAtoms: "22",
      });
      if (field !== "routeId")
        expect(mismatch.details, field).toMatchObject({
          input_reservation: { tokenizer_bound: { fallback: "profile_mismatch" } },
        });
    }
    bounds[0] = original;
    const failed = await probe({ payload: { messages: [{ role: "user", content: "Skip" }] } });
    expect(failed.response.status, await failed.response.text()).toBe(200);
    expect(failed.bill.hold!.heldAtoms).toBe(baseline.bill.hold!.heldAtoms);
    expect(failed.details).toMatchObject({
      input_reservation: { tokenizer_bound: { fallback: "count_unavailable" } },
    });
    const streamed = await probe({ stream: true });
    expect(streamed.bill.hold).toMatchObject({
      heldAtoms: "54",
      supplierHolds: [{ held_atoms: "54" }],
    });
    expect(streamed.bill.charge).toMatchObject({ customerAtoms: "22", supplierCostAtoms: "22" });
    bounds[0] = { ...original, channelRevision: original.channelRevision + 1 };
    const changed = await probe();
    expect(changed.bill.hold!.heldAtoms).toBe(baseline.bill.hold!.heldAtoms);
    bounds[0] = original;
    const unsupported = await probe({
      payload: {
        tools: [
          {
            type: "function",
            function: { name: "read", parameters: { type: "object", properties: {} } },
          },
        ],
      },
    });
    expect(unsupported.response.status, await unsupported.response.text()).toBe(200);
    expect(unsupported.details).toMatchObject({
      input_reservation: { tokenizer_bound: { fallback: "unsupported_request" } },
    });
  });
});

test.each([
  ["JSON", false],
  ["SSE", true],
] as const)(
  "shadow validates whole output against the provider and prices missing output without settling it over %s",
  async (_transport, stream) => {
    const logs = spyOn(console, "log").mockImplementation(() => undefined);
    try {
      await withMeter("shadow", async (probe) => {
        const observed = await probe({ stream });
        expect(observed.response.status, await observed.response.text()).toBe(200);
        expect(observed.bill.charge).toMatchObject({ customerAtoms: "22" });
        const read = async (id: string) => {
          const result = () =>
            logs.mock.calls
              .flatMap(([line]) =>
                typeof line === "string" && line.includes('"tokenizer_shadow"')
                  ? [JSON.parse(line)]
                  : [],
              )
              .find((row) => row.request_id === id)?.tokenizer;
          await waitFor(async () => !!result());
          return result();
        };
        expect(await read(observed.id)).toMatchObject({
          input_delta_tokens: "2",
          output_delta_tokens: "4",
          validation: "mismatch",
        });
        const partial = await probe({
          stream,
          usage: { prompt_tokens: 10, prompt_tokens_details: { cached_tokens: 4 } },
        });
        expect(await read(partial.id)).toMatchObject({
          validation: "candidate",
          output_tokens: 6,
          customer_atoms: "34",
          supplier_atoms: "34",
        });
        expect(partial.bill.charge).toBeNull();
        expect(partial.bill.hold?.state).toBe("UNKNOWN");
        const missing = await probe({ stream, usage: { prompt_tokens: 10 } });
        expect(await read(missing.id)).toMatchObject({ validation: "incomplete_input" });
        expect(missing.bill.charge).toBeNull();
        if (stream) {
          const repeated = await probe({
            stream,
            duplicateChoice: true,
            usage: { prompt_tokens: 10, prompt_tokens_details: { cached_tokens: 4 } },
          });
          expect(await read(repeated.id)).toMatchObject({ validation: "unsupported" });
          const hidden = await probe({
            stream,
            interimUsage: {
              completion_tokens: 3,
              completion_tokens_details: { reasoning_tokens: 2 },
            },
            usage: { prompt_tokens: 10, prompt_tokens_details: { cached_tokens: 4 } },
          });
          expect(await read(hidden.id)).toMatchObject({ validation: "unsupported" });
          expect(hidden.bill.charge).toBeNull();
          const floor = await probe({
            stream,
            interimUsage: { completion_tokens: 7 },
            usage: { prompt_tokens: 10, prompt_tokens_details: { cached_tokens: 4 } },
          });
          expect(await read(floor.id)).toMatchObject({ validation: "below_floor" });
        }
        const tooMany = await probe({
          stream,
          payload: { max_tokens: 4 },
          usage: { prompt_tokens: 10, prompt_tokens_details: { cached_tokens: 4 } },
        });
        const over = await read(tooMany.id);
        expect(over).toMatchObject({ validation: "unauthorized", output_tokens: 6 });
        expect(over.customer_atoms).toBeUndefined();
        expect(tooMany.bill.charge).toBeNull();
        const priced = await probe({
          stream,
          usage: { prompt_tokens: 880, prompt_tokens_details: { cached_tokens: 4 } },
        });
        expect(await read(priced.id)).toMatchObject({ validation: "outside_hold" });
        expect(priced.bill.charge).toBeNull();
        const exact = await probe({
          stream,
          usage: {
            prompt_tokens: 12,
            prompt_tokens_details: { cached_tokens: 4 },
            completion_tokens: 6,
          },
        });
        const compared = await read(exact.id);
        expect(compared).toMatchObject({
          validation: "match",
          input_delta_tokens: "0",
          output_delta_tokens: "0",
        });
        expect(JSON.stringify(compared)).not.toContain("hello");
        expect(exact.bill.charge).toMatchObject({ customerAtoms: "38" });
      });
    } finally {
      logs.mockRestore();
    }
  },
);

test.each(["JSON", "SSE without DONE", "input-only SSE without DONE"])(
  "an observed input above the certified bound disables later tightening even if the charge fits for %s",
  async (transport) => {
    await withMeter("billing", async (probe) => {
      const warning = spyOn(console, "error").mockImplementation(() => undefined);
      try {
        const observed = await probe({
          stream: transport !== "JSON",
          omitDone: true,
          usage: {
            prompt_tokens: 16,
            prompt_tokens_details: { cached_tokens: 4 },
            ...(!transport.startsWith("input-only") && { completion_tokens: 2 }),
          },
        });
        expect(observed.bill.hold?.heldAtoms).toBe("54");
        if (transport.startsWith("input-only")) expect(observed.bill.charge).toBeNull();
        else expect(observed.bill.charge?.customerAtoms).toBe("34");
        const [saved] =
          await db`SELECT proof_id,bound_tokens::text,observed_tokens::text FROM public.tokenizer_bound_violations WHERE request_id=${observed.id}`;
        expect(saved).toMatchObject({ bound_tokens: "15", observed_tokens: "16" });
        const reader = await db.reserve();
        try {
          expect(await createTokenizerBoundStore(reader).allowed(saved!.proof_id)).toBe(false);
        } finally {
          reader.release();
        }
        const next = await probe();
        expect(BigInt(next.bill.hold!.heldAtoms)).toBeGreaterThan(54n);
        expect(next.details).toMatchObject({
          input_reservation: { tokenizer_bound: { fallback: "bound_exceeded" } },
        });
        expect(
          warning.mock.calls.some(([line]) => String(line).includes("tokenizer_bound_exceeded")),
        ).toBe(true);
      } finally {
        warning.mockRestore();
      }
    });
  },
);

test.each(["JSON", "SSE"])(
  "a tighter hold must not fit an unauthorized estimated output into the budget over %s",
  async (transport) => {
    await withMeter("billing", async (probe) => {
      const missing = await probe({
        stream: transport === "SSE",
        payload: { max_tokens: 4 },
        usage: { prompt_tokens: 15, prompt_tokens_details: { cached_tokens: 0 } },
      });
      expect(missing.bill.hold?.heldAtoms).toBe("42");
      expect(missing.bill.charge).toBeNull();
      expect(missing.bill.hold?.state).toBe("UNKNOWN");
    });
  },
);

test("a locked stop list must quickly fall back to wire pricing without delaying billing", async () => {
  await withMeter("billing", async (probe) => {
    const prior = await probe();
    expect(prior.bill.hold?.heldAtoms).toBe("54");
    const locked = await db.begin(async (tx) => {
      await tx`LOCK TABLE public.tokenizer_bound_violations IN ACCESS EXCLUSIVE MODE`;
      const start = performance.now();
      const result = await probe();
      expect(performance.now() - start).toBeLessThan(1000);
      return result;
    });
    expect(locked.details).toMatchObject({
      input_reservation: { tokenizer_bound: { fallback: "check_unavailable" } },
    });
    expect(BigInt(locked.bill.hold!.heldAtoms)).toBeGreaterThan(54n);
    expect(locked.bill.charge?.customerAtoms).toBe("22");
    expect((await probe()).bill.hold?.heldAtoms).toBe("54");
  });
});

test("a clamp that loses the input bound releases both holds before dispatch", async () => {
  for (const clamp of ["counted", "count_lost"] as const) {
    await withMeter(
      "billing",
      async (probe) => {
        const { response, bill, requests } = await probe({ payload: { max_tokens: 88 } });
        if (clamp === "counted") {
          expect(response.status, await response.text()).toBe(200);
          expect(bill.hold?.heldAtoms).toBe("45");
          expect(requests[0]?.body.max_tokens).toBe(5);
          expect(bill.charge?.customerAtoms).toBe("22");
        } else {
          expect(response.status, await response.text()).toBe(422);
          expect(requests).toHaveLength(0);
          expect(bill.hold).toMatchObject({
            state: "RELEASED",
            heldAtoms: "45",
            supplierHolds: [{ state: "RELEASED" }],
          });
          expect(bill.charge).toBeNull();
        }
      },
      clamp,
    );
  }
});

test("aborting a blocked bound lookup must not leak an uncaught SQL cancellation or exhaust the next check", async () => {
  const store = createTokenizerBoundStore(db);
  const proof = "a".repeat(64);
  await db.begin(async (tx) => {
    await tx`LOCK TABLE public.tokenizer_bound_violations IN ACCESS EXCLUSIVE MODE`;
    const controller = new AbortController();
    const result = store.allowed(proof, controller.signal).then(
      () => null,
      (error: unknown) => error,
    );
    const until = performance.now() + 1000;
    try {
      while (true) {
        const [waiting] =
          await tx`SELECT 1 FROM pg_locks WHERE relation='public.tokenizer_bound_violations'::regclass AND database=(select oid from pg_database where datname=current_database()) AND NOT granted`;
        if (waiting) break;
        if (performance.now() > until)
          throw new Error("the bound check did not enter the lock queue");
      }
    } finally {
      controller.abort();
    }
    const error = await result;
    if (!(error instanceof Error)) throw new Error("Blocked query was not cancelled");
    const state = "errno" in error ? error.errno : undefined;
    if (state !== undefined) expect(state).toBe("57014");
    else expect(error).toMatchObject({ code: "ERR_POSTGRES_QUERY_CANCELLED" });
  });
  expect(await store.allowed(proof)).toBe(true);
});

test("symptom: a certified input bound prevents moderation settlement even with final provider counts", async () => {
  await withMeter(
    "billing",
    async (probe) => {
      for (const complete of [true, false]) {
        const result = await probe({
          stream: true,
          usage: {
            prompt_tokens: 10,
            prompt_tokens_details: { cached_tokens: 4 },
            ...(complete && { completion_tokens: 2 }),
          },
        });
        const wire = await result.response.text();
        expect(wire).not.toContain("hello");
        expect(result.bill.hold?.heldAtoms).toBe("54");
        if (complete)
          expect(result.bill.charge, wire).toMatchObject({
            outcome: "MODERATION_BLOCKED",
            customerAtoms: "22",
          });
        else {
          expect(result.bill.charge).toBeNull();
          expect(result.bill.hold?.state).toBe("UNKNOWN");
        }
      }
    },
    undefined,
    true,
  );
});
