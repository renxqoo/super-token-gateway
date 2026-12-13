import { builtinAdapterVersionId } from "../fixtures/provider-adapters.ts";
import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import { SSEParser, type SSEEvent } from "@gateway/ai";
import type { Operation, Usage } from "@gateway/ai/values";
import trajectories from "../fixtures/agent-replay/conversations.json";
import recovery from "../fixtures/agent-replay/recovery.json";
import {
  extendReplayHistory,
  geminiTestUsage,
  initialReplayHistory,
  prepareReplayParts,
  receiveReplayParts,
  replayEvents,
  replayRequestBody,
  replayRequestEvidence,
  replayResponse,
  type RecordedUsage,
  type ReplayConversation,
  type ReplayProtocol,
  type ReplayRound,
} from "./agent-replay-wire.ts";
import { db, internalCall, makeConfig, registerGatewayFixture } from "./gateway-fixture.ts";

registerGatewayFixture();

const builtin = { responses: "openai", messages: "anthropic", gemini: "gemini" } as const;
const customerRates = {
  input_tokens: { numerator: "2", denominator: "1" },
  cached_input_tokens: { numerator: "3", denominator: "1" },
  cache_write_tokens: { numerator: "5", denominator: "1" },
  output_tokens: { numerator: "7", denominator: "1" },
};
const supplierRates = {
  input_tokens: { numerator: "1", denominator: "1" },
  cached_input_tokens: { numerator: "2", denominator: "1" },
  cache_write_tokens: { numerator: "3", denominator: "1" },
  output_tokens: { numerator: "4", denominator: "1" },
};
const ceilings = {
  input_tokens: "1000000",
  cached_input_tokens: "1000000",
  cache_write_tokens: "1000000",
  output_tokens: "32768",
};

function pathFor(protocol: ReplayProtocol, model: string): string {
  return protocol === "gemini"
    ? `/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`
    : `/v1/${protocol}`;
}

function normalizeResponseId(event: Record<string, unknown>): Record<string, unknown> {
  if (!event.response || typeof event.response !== "object") return event;
  return { ...event, response: { ...event.response, id: "public-response-id" } };
}

function quote(
  protocol: ReplayProtocol,
  usage: RecordedUsage,
): { usage: Usage; customer: string; supplier: string } {
  const uncached = protocol === "messages" ? usage.input : usage.input - usage.cached;
  const write = usage.write ?? 0;
  return {
    usage: {
      input_tokens: String(uncached),
      cached_input_tokens: String(usage.cached),
      output_tokens: String(usage.output),
      ...(usage.reasoning === undefined ? {} : { reasoning_tokens: String(usage.reasoning) }),
      ...(usage.write === undefined ? {} : { cache_write_tokens: String(usage.write) }),
      ...(usage.write5m === undefined ? {} : { cache_write_5m_tokens: String(usage.write5m) }),
      ...(usage.write1h === undefined ? {} : { cache_write_1h_tokens: String(usage.write1h) }),
    },
    customer: String(uncached * 2 + usage.cached * 3 + write * 5 + usage.output * 7),
    supplier: String(uncached + usage.cached * 2 + write * 3 + usage.output * 4),
  };
}

type ReplayDispatch = {
  round: ReplayRound;
  index: number;
  usage: RecordedUsage;
  complete?: boolean;
  signToolCalls?: boolean;
};

async function withReplay(
  testName: string,
  selected: ReplayConversation,
  run: (context: {
    runtime: ReturnType<typeof createGatewayRuntime>;
    accountId: string;
    dispatch: (
      history: Record<string, unknown>[],
      dispatch: ReplayDispatch,
    ) => Promise<{ response: Response; events: Record<string, unknown>[] }>;
  }) => Promise<void>,
): Promise<void> {
  const { model, protocol } = selected;
  const operation: Operation = protocol;
  const publicModel = testName;
  const captured: { path: string; body: unknown }[] = [];
  let next: ReplayDispatch | undefined;
  let sentEvents: Record<string, unknown>[] | undefined;
  const expectedResults: { callId: string; images: number; result?: string }[] = [];
  const expectedSignatures: string[] = [];
  const expectedGeminiCalls: Record<string, unknown>[] = [];
  const upstream = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      const body = (await req.json()) as Record<string, unknown>;
      captured.push({ path: url.pathname + url.search, body });
      const scripted = next;
      next = undefined;
      const received = replayRequestEvidence(protocol, body);
      const signatures =
        protocol === "messages"
          ? (body.messages as { content: { type: string; signature?: string }[] }[]).flatMap(
              ({ content }) =>
                content.filter((part) => part.type === "thinking").map((part) => part.signature),
            )
          : [];
      const geminiCalls =
        protocol === "gemini"
          ? (body.contents as { role: string; parts: Record<string, unknown>[] }[])
              .filter((message) => message.role === "model")
              .flatMap((message) => message.parts.filter((part) => part.functionCall))
          : [];
      if (
        !Bun.deepEquals(signatures, expectedSignatures) ||
        !Bun.deepEquals(geminiCalls, expectedGeminiCalls) ||
        !scripted ||
        received.inputImages !== selected.inputImages ||
        !Bun.deepEquals(received.toolResults, expectedResults)
      ) {
        return Response.json(
          {
            error:
              "Replay request does not match the expected images, thinking signatures or streamed tool results",
          },
          { status: 422 },
        );
      }
      const parts = prepareReplayParts(
        scripted.round,
        scripted.index,
        () => `call_${crypto.randomUUID()}`,
      );
      if (protocol === "messages") {
        for (const part of parts) {
          if (part.kind !== "thought") continue;
          part.signature = Buffer.from(crypto.randomUUID()).toString("base64");
          expectedSignatures.push(part.signature);
        }
      }
      if (scripted.complete !== false) {
        const tools = parts.filter((part) => "callId" in part);
        if (protocol === "gemini") {
          for (const [index, part] of tools.entries()) {
            if (scripted.signToolCalls && (scripted.index + index) % 2 === 0) {
              part.signature = Buffer.from(
                `fixture-signature-${scripted.index}-${part.id}`,
              ).toString("base64");
            }
            expectedGeminiCalls.push({
              functionCall: { id: part.callId, name: part.name, args: { item: part.id } },
              ...(part.signature ? { thoughtSignature: part.signature } : {}),
            });
          }
        }
        expectedResults.push(
          ...tools
            .sort((a, b) => a.resultOrder - b.resultOrder)
            .map((part) => ({
              callId: part.callId,
              images: part.result === "image" ? 1 : 0,
              ...(protocol === "gemini" ? { result: `fixture result for item ${part.id}` } : {}),
            })),
        );
      }
      sentEvents = replayEvents(
        protocol,
        parts,
        scripted.usage,
        scripted.index,
        scripted.round.stop,
        scripted.complete,
      );
      return replayResponse(sentEvents);
    },
  });
  const runtime = createGatewayRuntime({
    db,
    config: makeConfig({ streamEstimatedSettlement: false }),
  });
  const publicServer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req, server) {
      return runtime.fetchPublic(req, { getPeerAddress: () => server.requestIP(req)?.address });
    },
  });
  try {
    await runtime.start();
    async function put(path: string, body: Record<string, unknown>) {
      const result = await internalCall(runtime.internalApp, "PUT", `/internal/v1/${path}`, body);
      expect(result.status, JSON.stringify(result.data.error)).toBe(200);
      return result.data;
    }
    const account = await put("billing-accounts", { name: testName, currency: "USD" });
    const supplier = await put("upstream-accounts", { name: testName });
    const accountId = String(account.id);
    await runtime.ledger.creditWallet({
      billing_account_id: accountId,
      currency: "USD",
      external_ref: testName,
      amount_atoms: "10000000000",
      kind: "CASH",
    });
    await runtime.ledger.rechargeSupplier({
      account_id: String(supplier.id),
      currency: "USD",
      external_ref: testName,
      amount_atoms: "10000000000",
    });
    const customer = await runtime.catalog.createPriceVersion({
      side: "CUSTOMER",
      currency: "USD",
      rates: customerRates,
      ceilings,
    });
    const cost = await runtime.catalog.createPriceVersion({
      side: "SUPPLIER",
      currency: "USD",
      rates: supplierRates,
      ceilings,
    });
    const channel = await put("channels", {
      account_id: supplier.id,
      name: testName,
      adapter_version_id: builtinAdapterVersionId(builtin[protocol]),
      base_url: upstream.url.origin,
      api_key: "replay-fixture-only",
    });
    await put("models", { name: publicModel, operations: [operation], max_output_tokens: 32768 });
    await put("routes", {
      channel_id: channel.id,
      model_name: publicModel,
      upstream_model: model,
      operation_allowlist: [operation],
      billing_price_id: customer.id,
      cost_version_id: cost.id,
    });
    const { key } = await put("api-keys", { name: testName, billing_account_id: accountId });
    await run({
      runtime,
      accountId,
      async dispatch(history, scripted) {
        expect(next).toBeUndefined();
        next = scripted;
        sentEvents = undefined;
        const previouslySent = captured.length;
        const response = await fetch(new URL(pathFor(protocol, publicModel), publicServer.url), {
          method: "POST",
          headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
          body: JSON.stringify(replayRequestBody(protocol, publicModel, history)),
        });
        const rejected = response.ok ? "" : await response.clone().text();
        expect(captured.length, `HTTP ${response.status} ${rejected.slice(0, 500)}`).toBe(
          previouslySent + 1,
        );
        expect(captured.at(-1)).toEqual({
          path: pathFor(protocol, model),
          body: replayRequestBody(protocol, model, history),
        });
        return { response, events: sentEvents ?? [] };
      },
    });
  } finally {
    await publicServer.stop(true);
    await upstream.stop(true);
    await runtime.close();
  }
}

async function assertReplayRound(
  runtime: ReturnType<typeof createGatewayRuntime>,
  response: Response,
  protocol: ReplayProtocol,
  events: Record<string, unknown>[],
  usage: RecordedUsage,
  hasOutput = true,
): Promise<Record<string, unknown>[]> {
  if (response.status !== 200) {
    expect(response.status, (await response.text()).slice(0, 500)).toBe(200);
  }
  const received = await readReplayStream(response);
  expect(received.map(({ event }) => event)).toEqual(
    events.map(({ type }) => (typeof type === "string" ? type : "message")),
  );
  const data = received.map(({ data }) => JSON.parse(data) as Record<string, unknown>);
  expect(data.map(normalizeResponseId)).toEqual(events.map(normalizeResponseId));
  const billed = await runtime.queries.getRequestBilling(response.headers.get("x-request-id")!);
  const expected = quote(protocol, usage);
  if (!hasOutput) {
    expect(billed).toMatchObject({
      charge: null,
      hold: {
        state: "UNKNOWN",
        deliveryReview: { reason: "NO_OUTPUT", usage: expected.usage },
        supplierHolds: [
          { state: "SETTLED", resolution: { supplier_cost_atoms: expected.supplier } },
        ],
      },
    });
    return data;
  }
  expect(billed).toMatchObject({
    hold: { state: "SETTLED" },
    charge: {
      outcome: "SETTLED",
      customerAtoms: expected.customer,
      supplierCostAtoms: expected.supplier,
    },
  });
  expect(billed.charge?.usage).toEqual(expected.usage);
  return data;
}

async function readReplayStream(response: Response): Promise<SSEEvent[]> {
  const parser = new SSEParser();
  const events: SSEEvent[] = [];
  for await (const bytes of response.body!) {
    events.push(...parser.feed(bytes));
  }
  events.push(...parser.feed(new Uint8Array(), true));
  return events;
}

for (const selected of trajectories as ReplayConversation[]) {
  test(`replays ${selected.model} agent rounds through Gateway in recorded tool order`, async () => {
    const { protocol } = selected;
    await withReplay(
      `agent-replay-${selected.model}`,
      selected,
      async ({ runtime, dispatch, accountId }) => {
        const history = initialReplayHistory(
          protocol,
          selected.inputImages,
          selected.earlierContextBytes,
        );
        for (const [index, round] of selected.rounds.entries()) {
          const usage = round.usage ?? geminiTestUsage;
          const { response, events } = await dispatch(history, { round, usage, index });
          const received = await assertReplayRound(
            runtime,
            response,
            protocol,
            events,
            usage,
            round.parts.length > 0,
          );
          extendReplayHistory(
            protocol,
            history,
            receiveReplayParts(protocol, received, round),
            index,
          );
        }
        const [charges] = await db`SELECT count(*)::int AS count FROM public.billing_charges
        WHERE billing_account_id = ${accountId}::uuid`;
        expect(charges?.count).toBe(
          selected.rounds.filter((round) => round.parts.length > 0).length,
        );
      },
    );
  });
}

test.each([
  { widths: [1, 2], inputImages: 0 },
  { widths: [3, 2, 1], inputImages: 1 },
  { widths: [2, 5, 3], inputImages: 2 },
])(
  "Gemini replays signed tool batches $widths and settles each independent turn",
  async ({ widths, inputImages }) => {
    const protocol = "gemini";
    const rounds: ReplayRound[] = widths.map((width, round) => ({
      parts: Array.from({ length: width }, (_, index) => ({
        kind: "tool",
        id: (round + 1) * 100 + index,
        resultOrder: round % 2 === 0 ? width - index - 1 : (index + 1) % width,
        result: round === 0 && index === 0 && inputImages > 0 ? "image" : "text",
      })),
      stop: "tool_use",
    }));
    rounds.push({ parts: [{ kind: "text" }], stop: "end_turn" });
    const selected = { model: "gemini-3-pro-preview", protocol, inputImages, rounds } as const;
    await withReplay(
      `agent-replay-gemini-signatures-${inputImages}`,
      selected,
      async ({ runtime, dispatch, accountId }) => {
        const history = initialReplayHistory(protocol, inputImages);
        const requests = new Set<string>();
        for (const [index, round] of rounds.entries()) {
          const usage = { input: 21 + 7 * index, cached: 2 + 3 * index, output: 4 + 5 * index };
          const { response, events } = await dispatch(history, {
            round,
            index,
            usage,
            signToolCalls: true,
          });
          const observed = await assertReplayRound(runtime, response, protocol, events, usage);
          const id = response.headers.get("x-request-id");
          expect(id).toBeTruthy();
          requests.add(id!);
          extendReplayHistory(
            protocol,
            history,
            receiveReplayParts(protocol, observed, round),
            index,
          );
          if (index === 0)
            history.push({ role: "user", parts: [{ text: "Continue with the next group." }] });
        }
        expect(requests.size).toBe(rounds.length);
        const [charges] = await db`SELECT count(*)::int AS count FROM public.billing_charges
      WHERE billing_account_id = ${accountId}::uuid`;
        expect(charges?.count).toBe(rounds.length);
      },
    );
  },
);

test("replays Gemini image work interrupted before stream completion, then settles the next user turn", async () => {
  const selected = recovery as ReplayConversation;
  const protocol = "gemini";
  await withReplay(
    "agent-replay-gemini-recovery",
    selected,
    async ({ runtime, dispatch, accountId }) => {
      const history = initialReplayHistory(protocol, selected.inputImages);
      const usage = geminiTestUsage;
      for (const [index, round] of selected.rounds.slice(0, 2).entries()) {
        const { response, events } = await dispatch(history, { round, usage, index });
        const received = await assertReplayRound(runtime, response, protocol, events, usage);
        extendReplayHistory(
          protocol,
          history,
          receiveReplayParts(protocol, received, round),
          index,
        );
      }
      const { response: interrupted } = await dispatch(history, {
        round: selected.rounds[2]!,
        index: 2,
        usage,
        complete: false,
      });
      expect(interrupted.status).toBe(200);
      const received = await readReplayStream(interrupted);
      expect(received.some((event) => event.data.includes("stream_truncated"))).toBe(true);
      expect(received.some((event) => event.data.includes("finishReason"))).toBe(false);
      const billing = await runtime.queries.getRequestBilling(
        interrupted.headers.get("x-request-id")!,
      );
      expect(billing.hold?.state).toBe("UNKNOWN");
      expect(billing.charge).toBeNull();

      history.push({ role: "user", parts: [{ text: "Continue the replay after the interrupt" }] });
      const { response, events } = await dispatch(history, {
        round: selected.rounds[3]!,
        usage,
        index: 3,
      });
      await assertReplayRound(runtime, response, protocol, events, usage);
      const [charges] = await db`SELECT count(*)::int AS count FROM public.billing_charges
      WHERE billing_account_id = ${accountId}::uuid`;
      expect(charges?.count).toBe(3);
    },
  );
});
