import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import {
  createInferenceRequestLogReader,
  createInferenceRequestLogWriter,
  type InferenceRequestLog,
} from "@gateway/ledger";
import {
  chatRequest,
  db,
  makeConfig,
  registerBillingFixture,
  seed,
  waitFor,
} from "./adversarial-billing-fixture.ts";

registerBillingFixture();

test.each([
  [1, 2, 3],
  [1, 3, 2],
  [2, 1, 3],
  [2, 3, 1],
  [3, 1, 2],
  [3, 2, 1],
])(
  "property: attempt diagnostics retain the newest version across writes (%i, %i, %i)",
  async (first, second, third) => {
    const reader = createInferenceRequestLogReader(db);
    const requestId = crypto.randomUUID();
    const attemptId = crypto.randomUUID();
    const row: InferenceRequestLog = {
      request_id: requestId,
      billing_request_id: null,
      billing_account_id: null,
      api_key_id: null,
      enterprise_member_id: null,
      started_at: new Date().toISOString(),
      duration_ms: 10,
      operation: "chat",
      model: null,
      channel: null,
      status: 502,
      error_code: "invalid_upstream_usage",
      error_message: null,
      attempts: [],
    };
    const persist = async (batch: { record: InferenceRequestLog; version: number }[]) => {
      const writer = createInferenceRequestLogWriter(db);
      for (const { record, version } of batch) {
        writer.record(record, [
          {
            request_id: record.request_id,
            attempt_id: attemptId,
            write_version: version,
            details: { order: 1, channel: "provider", upstream_request_id: `ticket-${version}` },
          },
        ]);
      }
      await writer.drain(5000);
    };
    const foreignId = crypto.randomUUID();
    try {
      const foreign = { ...row, request_id: foreignId };
      await persist([{ record: row, version: first }]);
      await persist([
        { record: foreign, version: 4 },
        { record: row, version: second },
        { record: row, version: third },
      ]);
      await persist([{ record: foreign, version: 5 }]);
      expect((await reader.diagnostics(requestId))?.attempts).toMatchObject([
        { attempt_id: attemptId, upstream_request_id: "ticket-3" },
      ]);
      expect((await reader.diagnostics(foreignId))?.attempts).toEqual([]);
    } finally {
      await db`DELETE FROM public.inference_attempt_diagnostics WHERE attempt_id = ${attemptId}`;
      await db`DELETE FROM public.inference_request_logs WHERE request_id IN (${requestId}, ${foreignId})`;
    }
  },
);

test("symptom: a foreign diagnostic masks the newest owner observation while the initial insert commits", async () => {
  const requestId = crypto.randomUUID();
  const attemptId = crypto.randomUUID();
  const started = Promise.withResolvers<number>();
  const release = Promise.withResolvers<void>();
  const first = db.begin(async (tx) => {
    await tx`INSERT INTO public.inference_attempt_diagnostics (attempt_id, request_id, write_version, details)
      VALUES (${attemptId}, ${requestId}, 1, '{"order":1,"channel":"first"}'::jsonb)`;
    const [backend] = await tx`SELECT pg_backend_pid() AS pid`;
    started.resolve(backend!.pid);
    await release.promise;
  });
  const writer = createInferenceRequestLogWriter(db);
  try {
    const backend = await Promise.race([
      started.promise,
      first.then(() => {
        throw new Error("Initial write ended early");
      }),
    ]);
    writer.record(
      {
        request_id: requestId,
        billing_request_id: null,
        billing_account_id: null,
        api_key_id: null,
        enterprise_member_id: null,
        started_at: new Date().toISOString(),
        duration_ms: 1,
        operation: "chat",
        model: null,
        channel: null,
        status: 200,
        error_code: null,
        error_message: null,
        attempts: [],
      },
      [
        {
          request_id: crypto.randomUUID(),
          attempt_id: attemptId,
          write_version: 4,
          details: { order: 1, channel: "foreign" },
        },
        {
          request_id: requestId,
          attempt_id: attemptId,
          write_version: 3,
          details: { order: 1, channel: "newest" },
        },
      ],
    );
    await waitFor(async () => {
      const [blocked] = await db`SELECT EXISTS (
        SELECT 1 FROM pg_stat_activity WHERE ${backend}::int = ANY(pg_blocking_pids(pid))
      ) AS waiting`;
      return blocked?.waiting === true;
    });
    release.resolve();
    await first;
    await writer.drain(5000);
    const result = await createInferenceRequestLogReader(db).diagnostics(requestId);
    expect(result?.attempts).toEqual([{ attempt_id: attemptId, order: 1, channel: "newest" }]);
  } finally {
    release.resolve();
    await first;
    await writer.drain(5000);
    await db`DELETE FROM public.inference_attempt_diagnostics WHERE attempt_id = ${attemptId}`;
    await db`DELETE FROM public.inference_request_logs WHERE request_id = ${requestId}`;
  }
});

test("property: generation lookup resolves opaque delivered IDs without persisting redacted IDs", async () => {
  await using upstream = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const payload = (await request.json()) as { messages: { content: string }[] };
      return Response.json({
        id: payload.messages[0]!.content,
        model: "generation-fixture",
        object: "chat.completion",
        choices: [
          { index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" },
        ],
        usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 },
      });
    },
  });
  const runtime = createGatewayRuntime({
    config: makeConfig({ accessLog: false }),
    db,
    wasmExecutor: null,
  });
  try {
    await runtime.start();
    const { call, customer, supplier, channel, key } = await seed(runtime, upstream.url.origin);
    const other = await call("PUT", "/internal/v1/billing-accounts", {
      name: "generation-lookup-" + crypto.randomUUID(),
      currency: "USD",
    });
    const otherKey = await call("PUT", "/internal/v1/api-keys", {
      billing_account_id: other.id,
      name: "generation lookup isolation",
    });
    const lookup = (id: string, apiKey: string) =>
      runtime.fetchPublic(
        new Request("http://gateway.local/v1/generation?" + new URLSearchParams({ id }), {
          headers: { authorization: "Bearer " + apiKey },
        }),
      );
    const model = "generation-fixture";
    await call("PUT", "/internal/v1/models", {
      name: model,
      operations: ["chat"],
      max_output_tokens: 50,
    });
    await call("PUT", "/internal/v1/routes", {
      model_name: model,
      channel_id: channel.id,
      upstream_model: model,
      operation_allowlist: ["chat"],
      billing_price_id: customer.id,
      cost_version_id: supplier.id,
    });
    for (const id of [
      "resp-normal",
      "opaque+region=17",
      " opaque+region=17 ",
      " \t ",
      "gen_3a074100-d5c8-4cdf-a665-68b737ea441c",
      "https://provider.example/generations/one",
      "resp\u0000with-delimiter",
      "AIza" + "A".repeat(35),
    ]) {
      const response = await runtime.fetchPublic(
        chatRequest(key, model, {
          messages: [{ role: "user", content: id }],
          stream: false,
        }),
      );
      expect(response.status).toBe(200);
      const requestId = response.headers.get("x-request-id")!;
      expect(await response.json()).toMatchObject({ id });
      await waitFor(async () => {
        const page = await call("GET", "/internal/v1/request-logs");
        return (page.items as InferenceRequestLog[]).some((row) => row.request_id === requestId);
      });

      const result = await lookup(id, key);
      expect(result.status, id).toBe(200);
      expect(await result.json()).toMatchObject({ data: { id: requestId, response_id: id } });
      const otherResult = await lookup(id, String(otherKey.key));
      expect(otherResult.status).toBe(404);
      await otherResult.body?.cancel();
      const stored = await call("GET", "/internal/v1/requests/" + requestId);
      const [log] =
        await db`SELECT response_id, response_id_digest FROM public.inference_request_logs WHERE request_id = ${requestId}`;
      const rawAllowed = id === "resp-normal" || id.startsWith("gen_");
      expect(log?.response_id).toBe(rawAllowed ? id : null);
      expect(Boolean(log?.response_id_digest)).toBe(!rawAllowed);
      expect(JSON.stringify(stored.diagnostics).includes(id)).toBe(rawAllowed);
    }
  } finally {
    await runtime.close();
  }
});
