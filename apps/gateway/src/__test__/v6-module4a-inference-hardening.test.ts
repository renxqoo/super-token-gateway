import { describe, expect, test } from "bun:test";
import type { SettlementItem } from "@gateway/billing";
import { compileRatingPlan, DEFAULT_CURRENCY_DECIMALS, type RateCard } from "@gateway/kernel";
import type { SQL } from "bun";
import { dispatchCountTokens } from "../inference/count-tokens.ts";
import { backfillCardCeilings } from "../pricing.ts";
import { proxyInferenceRequest } from "../proxy.ts";
import { createRequestLogWriter, type InferenceRequestLogEntry } from "../request-log-writer.ts";
import { makeGatewayUnitFixture, TEST_RAW_KEY } from "./test-fixture.ts";

function createRecordingSql(
  handler?: (sql: string, params: readonly unknown[]) => Promise<unknown[]> | unknown[],
) {
  const fn = async (strings: TemplateStringsArray, ...params: unknown[]) => {
    const sql = strings.join("?");
    return handler ? await handler(sql, params) : [];
  };
  const dbWithHelpers = Object.assign(fn, {
    array(values: unknown[], type?: string) {
      return { kind: "array", values: [...values], type };
    },
    json(value: unknown) {
      return value;
    },
  });
  return dbWithHelpers as unknown as SQL;
}

describe("Module 4A stream and unary regressions", () => {
  test("symptom: mid-stream stream_interrupted and final-flush PolicyBlockError settle and log as HTTP 200 with null error_code", async () => {
    const encoder = new TextEncoder();
    let scenario: "truncated" | "final_flush_pii" = "truncated";
    const srv = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () =>
        new Response(
          new ReadableStream({
            async start(controller) {
              if (scenario === "truncated") {
                controller.enqueue(
                  encoder.encode(
                    'data: {"id":"cmpl-trunc","object":"chat.completion.chunk","created":1,"model":"gpt-4o","choices":[{"index":0,"delta":{"role":"assistant","content":"Partial reply"},"finish_reason":null}]}\n\n',
                  ),
                );
                await Bun.sleep(15);
                controller.enqueue(encoder.encode('data: {"id":"cmpl-trunc","incomplete'));
                controller.close();
                return;
              }
              const safePadding = "Safe introductory words ".repeat(6);
              controller.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify({
                    id: "cmpl-pii-tail",
                    object: "chat.completion.chunk",
                    created: 1,
                    model: "gpt-4o",
                    choices: [{ index: 0, delta: { content: safePadding }, finish_reason: null }],
                  })}\n\n`,
                ),
              );
              await Bun.sleep(15);
              controller.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify({
                    id: "cmpl-pii-tail",
                    object: "chat.completion.chunk",
                    created: 1,
                    model: "gpt-4o",
                    choices: [
                      {
                        index: 0,
                        delta: { content: "email alice@example.com" },
                        finish_reason: "stop",
                      },
                    ],
                  })}\n\n`,
                ),
              );
              controller.enqueue(encoder.encode("data: [DONE]\n\n"));
              controller.close();
            },
          }),
          { status: 200, headers: { "content-type": "text/event-stream" } },
        ),
    });

    const settledItems: SettlementItem[] = [];
    const loggedEntries: InferenceRequestLogEntry[] = [];
    const fxTrunc = makeGatewayUnitFixture({ upstreamBaseUrl: `http://127.0.0.1:${srv.port}/v1` });
    const baseSubmit1 = fxTrunc.deps.settlementBatcher.submit.bind(fxTrunc.deps.settlementBatcher);
    const trackingWriter1 = createRequestLogWriter({
      db: {} as unknown as SQL,
      mode: "errors_only",
      metrics: fxTrunc.deps.metrics,
    });
    trackingWriter1.enqueue = (entry) => {
      loggedEntries.push(entry);
    };

    const fxPii = makeGatewayUnitFixture({
      upstreamBaseUrl: `http://127.0.0.1:${srv.port}/v1`,
      piiMode: "block",
    });
    const baseSubmit2 = fxPii.deps.settlementBatcher.submit.bind(fxPii.deps.settlementBatcher);
    const trackingWriter2 = createRequestLogWriter({
      db: {} as unknown as SQL,
      mode: "errors_only",
      metrics: fxPii.deps.metrics,
    });
    trackingWriter2.enqueue = (entry) => {
      loggedEntries.push(entry);
    };

    try {
      scenario = "truncated";
      const res1 = await proxyInferenceRequest({
        deps: {
          ...fxTrunc.deps,
          requestLogWriter: trackingWriter1,
          settlementBatcher: {
            submit: async (item) => {
              settledItems.push(item);
              return baseSubmit1(item);
            },
            drain: async () => undefined,
          },
        },
        operation: "chat",
        request: new Request("http://gw.local/v1/chat/completions", {
          method: "POST",
          headers: { authorization: `Bearer ${TEST_RAW_KEY}`, "content-type": "application/json" },
          body: JSON.stringify({
            model: "gpt-4o",
            stream: true,
            messages: [{ role: "user", content: "hi" }],
          }),
        }),
      });
      const sse1 = await res1.text();
      expect(sse1).toContain("stream_interrupted");
      expect(settledItems[0]?.errorCode).toBe("stream_interrupted");
      expect(loggedEntries[0]?.http_status).toBe(502);
      expect(loggedEntries[0]?.error_code).toBe("stream_interrupted");
      expect(loggedEntries[0]?.attempts[0]?.status).toBe(502);
      expect(loggedEntries[0]?.attempts[0]?.error_code).toBe("stream_interrupted");

      scenario = "final_flush_pii";
      const res2 = await proxyInferenceRequest({
        deps: {
          ...fxPii.deps,
          requestLogWriter: trackingWriter2,
          settlementBatcher: {
            submit: async (item) => {
              settledItems.push(item);
              return baseSubmit2(item);
            },
            drain: async () => undefined,
          },
        },
        operation: "chat",
        request: new Request("http://gw.local/v1/chat/completions", {
          method: "POST",
          headers: { authorization: `Bearer ${TEST_RAW_KEY}`, "content-type": "application/json" },
          body: JSON.stringify({
            model: "gpt-4o",
            stream: true,
            messages: [{ role: "user", content: "hi" }],
          }),
        }),
      });
      const sse2 = await res2.text();
      expect(sse2).toContain("content_blocked");
      expect(sse2).not.toContain("alice@example.com");
      expect(settledItems[1]?.errorCode).toBe("content_blocked");
      expect(loggedEntries[1]?.http_status).toBe(400);
      expect(loggedEntries[1]?.error_code).toBe("content_blocked");
      expect(loggedEntries[1]?.attempts[0]?.status).toBe(400);
    } finally {
      fxTrunc.close();
      fxPii.close();
      srv.stop(true);
    }
  });

  test("symptom: repeated SSE keepalive comments reset firstContentTimeoutMs indefinitely", async () => {
    const encoder = new TextEncoder();
    const keepaliveSrv = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () =>
        new Response(
          new ReadableStream({
            async start(controller) {
              for (let i = 0; i < 40; i++) {
                try {
                  controller.enqueue(encoder.encode(": keepalive\n\n"));
                } catch {
                  break;
                }
                await Bun.sleep(100);
              }
              try {
                controller.close();
              } catch {}
            },
          }),
          { status: 200, headers: { "content-type": "text/event-stream" } },
        ),
    });

    const fx = makeGatewayUnitFixture({
      upstreamBaseUrl: `http://127.0.0.1:${keepaliveSrv.port}/v1`,
    });
    const tightConfig = { ...fx.deps.config, firstContentTimeoutMs: 500 };
    try {
      const t0 = performance.now();
      const res = await proxyInferenceRequest({
        deps: { ...fx.deps, config: tightConfig },
        operation: "chat",
        request: new Request("http://gw.local/v1/chat/completions", {
          method: "POST",
          headers: { authorization: `Bearer ${TEST_RAW_KEY}`, "content-type": "application/json" },
          body: JSON.stringify({
            model: "gpt-4o",
            stream: true,
            messages: [{ role: "user", content: "hi" }],
          }),
        }),
      });
      const elapsed = performance.now() - t0;
      expect(res.status).toBe(503);
      expect(await res.text()).toContain("first_content_timeout");
      expect(elapsed).toBeLessThan(2_000);
    } finally {
      fx.close();
      keepaliveSrv.stop(true);
    }
  });

  test("symptom: unary video persists async_tasks after settleSuccess without request_pricing_context, hardcodes 200 on 201/202/204, reflects unsafe HTML/SVG content types, and omits upstreamAccountId responseExtractors", async () => {
    let upMode: "video" | "201_json" | "204_empty" | "svg_binary" | "html_400" | "extractor" =
      "video";
    let backupHits = 0;
    const srv1 = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => {
        if (upMode === "video") {
          return Response.json({ id: "vid_up_1", status: "queued", seconds: 4 }, { status: 202 });
        }
        if (upMode === "201_json") {
          return Response.json(
            {
              id: "cmpl-201",
              object: "chat.completion",
              created: 1,
              model: "gpt-4o",
              choices: [
                {
                  index: 0,
                  message: { role: "assistant", content: "created" },
                  finish_reason: "stop",
                },
              ],
              usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
            },
            { status: 201 },
          );
        }
        if (upMode === "extractor") {
          return Response.json({
            id: "cmpl-ext",
            object: "chat.completion",
            created: 1,
            model: "gpt-4o",
            x_tool_runs: 3,
            choices: [
              { index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" },
            ],
            usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
          });
        }
        if (upMode === "204_empty") {
          return new Response(null, {
            status: 204,
            headers: { "content-type": "application/json" },
          });
        }
        if (upMode === "svg_binary") {
          return new Response("<svg onload=alert(1)/>", {
            status: 200,
            headers: { "content-type": "image/svg+xml; charset=utf-8" },
          });
        }
        return new Response("<html><script>alert(1)</script></html>", {
          status: 400,
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      },
    });
    const srv2 = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => {
        backupHits += 1;
        return Response.json({ id: "vid_backup", status: "queued" });
      },
    });

    const events: string[] = [];
    let failInsert = false;
    let capturedPricingCtx: unknown = null;
    const db = createRecordingSql((sql, params) => {
      if (sql.includes("INSERT INTO public.async_tasks")) {
        events.push("insert_async_task");
        if (failInsert) throw new Error("pg async_tasks write failed");
        capturedPricingCtx = params[12];
        return [
          {
            id: params[0],
            request_id: params[1],
            charge_id: params[2],
            organization_id: params[3],
            api_key_id: params[4],
            channel_id: params[5],
            channel_key_id: params[6],
            model_public_id: params[7],
            operation: "videos",
            upstream_task_id: params[8],
            status: params[9],
            user_cancelled: false,
            upstream_billed: false,
            failure_category: null,
            refund_eligibility: params[10],
            refund_tx_id: null,
            result_json: params[11],
            request_pricing_context: params[12],
            created_at: "2026-06-01T00:00:00.000000Z",
            updated_at: "2026-06-01T00:00:00.000000Z",
            completed_at: null,
          },
        ];
      }
      return [];
    });

    const fx = makeGatewayUnitFixture({
      upstreamBaseUrl: `http://127.0.0.1:${srv1.port}/v1`,
      secondUpstreamBaseUrl: `http://127.0.0.1:${srv2.port}/v1`,
      operationCap: ["chat", "videos"],
    });
    const videoPlan = compileRatingPlan({
      rateCards: [
        backfillCardCeilings(
          {
            id: "rc-vid-cust",
            side: "CUSTOMER",
            currency: "USD",
            basis: "PROVIDER_USAGE",
            model: fx.model.publicId,
            operation: "videos",
            rates: { video_seconds: { numerator: "1000000", denominator: "1" } },
            ceilings: { video_seconds: "60" },
          },
          fx.model,
        ),
        backfillCardCeilings(
          {
            id: "rc-vid-sup",
            side: "SUPPLIER",
            currency: "USD",
            basis: "PROVIDER_USAGE",
            model: fx.model.publicId,
            operation: "videos",
            rates: { video_seconds: { numerator: "500000", denominator: "1" } },
            ceilings: { video_seconds: "60" },
          },
          fx.model,
        ),
      ],
      currencyDecimals: DEFAULT_CURRENCY_DECIMALS,
    });
    const videoSnapshot = { ...fx.snapshot, pricingPlan: videoPlan };
    const baseSubmit = fx.deps.settlementBatcher.submit.bind(fx.deps.settlementBatcher);
    const depsWithDb = {
      ...fx.deps,
      db,
      snapshotStore: { ...fx.deps.snapshotStore, get: () => videoSnapshot },
      settlementBatcher: {
        submit: async (item: SettlementItem) => {
          events.push(`settle:${item.id ?? "none"}`);
          const res = await baseSubmit(item);
          return { ...res, chargeId: item.id ?? res.chargeId };
        },
        drain: async () => undefined,
      },
    };

    try {
      upMode = "video";
      failInsert = true;
      const failedTaskRes = await proxyInferenceRequest({
        deps: depsWithDb,
        operation: "videos",
        request: new Request("http://gw.local/v1/videos", {
          method: "POST",
          headers: { authorization: `Bearer ${TEST_RAW_KEY}`, "content-type": "application/json" },
          body: JSON.stringify({ model: "gpt-4o", prompt: "waves", seconds: 4, quality: "hd" }),
        }),
      });
      expect(failedTaskRes.status).toBe(503);
      expect(await failedTaskRes.text()).toContain("async_task_persist_failed");
      expect(events).toEqual(["insert_async_task"]);
      expect(backupHits).toBe(0);
      const stAfterFail = await fx.quotaGuard.inspectOrgState(fx.apiKeyRecord.organizationId);
      expect(stAfterFail?.holdsCount).toBe(0);

      events.length = 0;
      failInsert = false;
      const okVideoRes = await proxyInferenceRequest({
        deps: depsWithDb,
        operation: "videos",
        request: new Request("http://gw.local/v1/videos", {
          method: "POST",
          headers: { authorization: `Bearer ${TEST_RAW_KEY}`, "content-type": "application/json" },
          body: JSON.stringify({ model: "gpt-4o", prompt: "waves", seconds: 4, quality: "hd" }),
        }),
      });
      expect(okVideoRes.status).toBe(202);
      expect(events[0]).toBe("insert_async_task");
      expect(events[1]?.startsWith("settle:")).toBe(true);
      expect(capturedPricingCtx).toMatchObject({ attrs: { quality: "hd" } });

      upMode = "201_json";
      const res201 = await proxyInferenceRequest({
        deps: fx.deps,
        operation: "chat",
        request: new Request("http://gw.local/v1/chat/completions", {
          method: "POST",
          headers: { authorization: `Bearer ${TEST_RAW_KEY}`, "content-type": "application/json" },
          body: JSON.stringify({ model: "gpt-4o", messages: [{ role: "user", content: "hi" }] }),
        }),
      });
      expect(res201.status).toBe(201);

      upMode = "204_empty";
      const res204 = await proxyInferenceRequest({
        deps: fx.deps,
        operation: "chat",
        request: new Request("http://gw.local/v1/chat/completions", {
          method: "POST",
          headers: { authorization: `Bearer ${TEST_RAW_KEY}`, "content-type": "application/json" },
          body: JSON.stringify({ model: "gpt-4o", messages: [{ role: "user", content: "hi" }] }),
        }),
      });
      expect(res204.status).toBe(204);

      upMode = "svg_binary";
      const resSvg = await proxyInferenceRequest({
        deps: fx.deps,
        operation: "chat",
        request: new Request("http://gw.local/v1/chat/completions", {
          method: "POST",
          headers: { authorization: `Bearer ${TEST_RAW_KEY}`, "content-type": "application/json" },
          body: JSON.stringify({ model: "gpt-4o", messages: [{ role: "user", content: "hi" }] }),
        }),
      });
      expect(resSvg.status).toBe(200);
      expect(resSvg.headers.get("content-type")).toBe("application/octet-stream");

      upMode = "html_400";
      const resHtml = await proxyInferenceRequest({
        deps: fx.deps,
        operation: "chat",
        request: new Request("http://gw.local/v1/chat/completions", {
          method: "POST",
          headers: { authorization: `Bearer ${TEST_RAW_KEY}`, "content-type": "application/json" },
          body: JSON.stringify({ model: "gpt-4o", messages: [{ role: "user", content: "hi" }] }),
        }),
      });
      expect(resHtml.status).toBe(400);
      expect(resHtml.headers.get("content-type")).toBe("application/octet-stream");

      upMode = "extractor";
      const primaryKeyId = fx.snapshot.routesByModelId.get(fx.model.id)![0]!.channel.keys[0]!.id;
      const extractorCard: RateCard = {
        id: "rc-ext-acct",
        side: "CUSTOMER",
        currency: "USD",
        basis: "PROVIDER_USAGE",
        model: fx.model.publicId,
        operation: "chat",
        rates: {},
        ceilings: { input_tokens: "128000", output_tokens: "4096" },
        formula: {
          version: 1,
          mode: "expression",
          expr: "custom.tool_runs * 0.5",
          reserve_expr: "5",
          custom_extractors: [
            { name: "tool_runs", source: "response", path: "x_tool_runs", ceiling: "10" },
          ],
        },
      };
      const extractorPlan = compileRatingPlan({
        rateCards: [
          backfillCardCeilings(
            {
              id: "rc-plain-chat",
              side: "CUSTOMER",
              currency: "USD",
              basis: "PROVIDER_USAGE",
              model: fx.model.publicId,
              operation: "chat",
              rates: {
                input_tokens: { numerator: "1000", denominator: "1" },
                output_tokens: { numerator: "1000", denominator: "1" },
              },
              ceilings: {},
            },
            fx.model,
          ),
        ],
        modifiers: [
          {
            id: "mod-acct-extractor",
            layer: "PRODUCT",
            kind: "EXACT_RATE_CARD",
            stacking: "EXCLUSIVE",
            priority: 10,
            enabled: true,
            match: {
              side: "CUSTOMER",
              model: fx.model.publicId,
              operation: "chat",
              upstream_account_id: primaryKeyId,
            },
            rate_card: extractorCard,
          },
        ],
        currencyDecimals: DEFAULT_CURRENCY_DECIMALS,
      });
      const extSettled: SettlementItem[] = [];
      const extRes = await proxyInferenceRequest({
        deps: {
          ...fx.deps,
          snapshotStore: {
            ...fx.deps.snapshotStore,
            get: () => ({ ...fx.snapshot, pricingPlan: extractorPlan }),
          },
          settlementBatcher: {
            submit: async (item) => {
              extSettled.push(item);
              return baseSubmit(item);
            },
            drain: async () => undefined,
          },
        },
        operation: "chat",
        request: new Request("http://gw.local/v1/chat/completions", {
          method: "POST",
          headers: { authorization: `Bearer ${TEST_RAW_KEY}`, "content-type": "application/json" },
          body: JSON.stringify({ model: "gpt-4o", messages: [{ role: "user", content: "hi" }] }),
        }),
      });
      expect(extRes.status).toBe(200);
      expect(extSettled[0]?.customerCostAtoms).toBe(1_500_000_000n);

      const anthropicErrSrv = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: () =>
          new Response("<html>bad</html>", {
            status: 400,
            headers: { "content-type": "application/xhtml+xml" },
          }),
      });
      const fxCount = makeGatewayUnitFixture({
        upstreamBaseUrl: `http://127.0.0.1:${anthropicErrSrv.port}`,
        preset: "anthropic",
        modelPublicId: "claude-sonnet",
      });
      try {
        const countRoute = fxCount.snapshot.routesByModelId.get(fxCount.model.id)![0]!;
        const countRes = await dispatchCountTokens({
          deps: fxCount.deps,
          protocol: "messages",
          requestId: "req-ct-xss",
          clientBody: {
            model: "claude-sonnet",
            max_tokens: 16,
            messages: [{ role: "user", content: "hi" }],
          },
          clientHeaders: new Headers(),
          estimatedTokens: 5,
          candidates: [
            { model: fxCount.model, route: countRoute, channelKey: countRoute.channel.keys[0]! },
          ],
          signal: new AbortController().signal,
        });
        expect(countRes.status).toBe(400);
        expect(countRes.headers.get("content-type")).toBe("application/octet-stream");
      } finally {
        fxCount.close();
        anthropicErrSrv.stop(true);
      }
    } finally {
      fx.close();
      srv1.stop(true);
      srv2.stop(true);
    }
  });
});
