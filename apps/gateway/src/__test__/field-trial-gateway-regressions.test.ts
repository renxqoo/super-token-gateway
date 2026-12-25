import { describe, expect, test } from "bun:test";
import {
  createMemoryQuotaGuard,
  type SettlementBatcher,
  type SettlementItem,
} from "@gateway/billing";
import type { SQL } from "bun";
import { createGatewayApp } from "../app.ts";
import { loadGatewayConfig } from "../config.ts";
import { proxyInferenceRequest } from "../proxy.ts";
import { buildPublicPricingSummary } from "../public-pricing-summary.ts";
import {
  makeGatewayUnitFixture,
  TEST_KEY_HASH,
  TEST_KEY_PEPPER,
  TEST_KEYRING,
  TEST_RAW_KEY,
} from "./test-fixture.ts";

describe("Field-trial gateway regressions (P1-2, P2-3, P2-6, P2-7, P3-2, P3-4, P3-7)", () => {
  test("symptom: gateway admits and dispatches empty required fields instead of returning 400 invalid_request before reservation", async () => {
    let upstreamHits = 0;
    const srv = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => {
        upstreamHits += 1;
        return Response.json({ ok: true });
      },
    });
    const fx = makeGatewayUnitFixture({ upstreamBaseUrl: `http://127.0.0.1:${srv.port}/v1` });
    try {
      const cases = [
        {
          op: "chat" as const,
          url: "http://gw.local/v1/chat/completions",
          body: { model: "gpt-4o", messages: [] },
        },
        {
          op: "responses" as const,
          url: "http://gw.local/v1/responses",
          body: { model: "gpt-4o" },
        },
        {
          op: "messages" as const,
          url: "http://gw.local/v1/messages",
          body: { model: "gpt-4o", messages: [{ role: "user", content: "hi" }] },
        },
        {
          op: "messages" as const,
          url: "http://gw.local/v1/messages",
          body: { model: "gpt-4o", max_tokens: 16, messages: [] },
        },
        {
          op: "gemini" as const,
          url: "http://gw.local/v1beta/models/gpt-4o:generateContent",
          body: { contents: [] },
          modelFromPath: "gpt-4o",
        },
        {
          op: "completions" as const,
          url: "http://gw.local/v1/completions",
          body: { model: "gpt-4o", prompt: "" },
        },
        {
          op: "embeddings" as const,
          url: "http://gw.local/v1/embeddings",
          body: { model: "gpt-4o", input: [] },
        },
      ];
      for (const c of cases) {
        const res = await proxyInferenceRequest({
          deps: fx.deps,
          operation: c.op,
          modelFromPath: c.modelFromPath,
          request: new Request(c.url, {
            method: "POST",
            headers: {
              authorization: `Bearer ${TEST_RAW_KEY}`,
              "content-type": "application/json",
            },
            body: JSON.stringify(c.body),
          }),
        });
        expect(res.status, `${c.op} ${JSON.stringify(c.body)}`).toBe(400);
        expect(await res.text()).toContain("invalid_request");
      }
      expect(upstreamHits).toBe(0);
      const st = await fx.quotaGuard.inspectOrgState(fx.apiKeyRecord.organizationId);
      expect(st?.reservedAtoms).toBe(0n);
      expect(st?.holdsCount).toBe(0);
    } finally {
      fx.close();
      srv.stop(true);
    }
  });

  test("symptom: gateway allows max_tokens exceeding model.maxOutputTokens instead of returning 400 invalid_request", async () => {
    let upstreamHits = 0;
    const srv = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => {
        upstreamHits += 1;
        return Response.json({
          id: "cmpl-1",
          object: "chat.completion",
          created: 1700000000,
          model: "gpt-4o",
          choices: [
            { index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" },
          ],
          usage: { prompt_tokens: 8, completion_tokens: 2, total_tokens: 10 },
        });
      },
    });
    const fx = makeGatewayUnitFixture({ upstreamBaseUrl: `http://127.0.0.1:${srv.port}/v1` });
    try {
      const rejected = await proxyInferenceRequest({
        deps: fx.deps,
        operation: "chat",
        request: new Request("http://gw.local/v1/chat/completions", {
          method: "POST",
          headers: { authorization: `Bearer ${TEST_RAW_KEY}`, "content-type": "application/json" },
          body: JSON.stringify({
            model: "gpt-4o",
            max_tokens: 1_000_000,
            messages: [{ role: "user", content: "hi" }],
          }),
        }),
      });
      expect(rejected.status).toBe(400);
      const body = (await rejected.json()) as { error: { code: string; message: string } };
      expect(body.error.code).toBe("invalid_request");
      expect(body.error.message).toContain("exceeds model max_output_tokens (4096)");
      expect(upstreamHits).toBe(0);
      const st = await fx.quotaGuard.inspectOrgState(fx.apiKeyRecord.organizationId);
      expect(st?.reservedAtoms).toBe(0n);
      expect(st?.holdsCount).toBe(0);
    } finally {
      fx.close();
      srv.stop(true);
    }
  });

  test("symptom: Gemini :streamGenerateContent without ?alt=sse returns text/event-stream instead of streaming JSON array", async () => {
    const encoder = new TextEncoder();
    const srv = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () =>
        new Response(
          new ReadableStream({
            async start(controller) {
              controller.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify({
                    candidates: [
                      { index: 0, content: { role: "model", parts: [{ text: "Hello " }] } },
                    ],
                  })}\n\n`,
                ),
              );
              await Bun.sleep(10);
              controller.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify({
                    candidates: [
                      { index: 0, content: { role: "model", parts: [{ text: "Gemini" }] } },
                    ],
                  })}\n\n`,
                ),
              );
              controller.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify({
                    candidates: [{ index: 0, finishReason: "STOP" }],
                    usageMetadata: {
                      promptTokenCount: 10,
                      candidatesTokenCount: 4,
                      totalTokenCount: 14,
                    },
                  })}\n\n`,
                ),
              );
              controller.close();
            },
          }),
          { status: 200, headers: { "content-type": "text/event-stream" } },
        ),
    });
    const fx = makeGatewayUnitFixture({
      upstreamBaseUrl: `http://127.0.0.1:${srv.port}`,
      preset: "gemini",
      modelPublicId: "gemini-flash-test",
    });
    try {
      const jsonArrayRes = await proxyInferenceRequest({
        deps: fx.deps,
        operation: "gemini",
        modelFromPath: "gemini-flash-test",
        streamFromPath: true,
        request: new Request(
          "http://gw.local/v1beta/models/gemini-flash-test:streamGenerateContent",
          {
            method: "POST",
            headers: { "x-goog-api-key": TEST_RAW_KEY, "content-type": "application/json" },
            body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: "hi" }] }] }),
          },
        ),
      });
      expect(jsonArrayRes.status).toBe(200);
      expect(jsonArrayRes.headers.get("content-type")).toBe("application/json; charset=utf-8");
      expect(jsonArrayRes.headers.get("cache-control")).toBe("no-cache, no-store");
      expect(jsonArrayRes.headers.get("x-content-type-options")).toBe("nosniff");
      const items = (await jsonArrayRes.json()) as Array<{
        candidates: Array<{
          content?: { role?: string; parts?: Array<{ text?: string }> };
          finishReason?: string;
        }>;
      }>;
      expect(items).toHaveLength(3);
      expect(items[0]?.candidates[0]?.content?.parts?.[0]?.text).toBe("Hello ");
      expect(items[1]?.candidates[0]?.content?.parts?.[0]?.text).toBe("Gemini");
      expect(items[2]?.candidates[0]?.finishReason).toBe("STOP");
      expect(items[2]?.candidates[0]?.content).toEqual({ role: "model", parts: [] });

      const sseRes = await proxyInferenceRequest({
        deps: fx.deps,
        operation: "gemini",
        modelFromPath: "gemini-flash-test",
        streamFromPath: true,
        request: new Request(
          "http://gw.local/v1beta/models/gemini-flash-test:streamGenerateContent?alt=sse",
          {
            method: "POST",
            headers: { "x-goog-api-key": TEST_RAW_KEY, "content-type": "application/json" },
            body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: "hi" }] }] }),
          },
        ),
      });
      expect(sseRes.status).toBe(200);
      expect(sseRes.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
      expect(await sseRes.text()).toContain("data: ");
    } finally {
      fx.close();
      srv.stop(true);
    }
  });

  test("symptom: client abort after empty role-only SSE frame bills output_tokens 1 and omits client_aborted error_code", async () => {
    const encoder = new TextEncoder();
    let mode: "role_only" | "with_text" = "role_only";
    const srv = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () =>
        new Response(
          new ReadableStream({
            async start(controller) {
              controller.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify({
                    id: "cmpl-abort",
                    object: "chat.completion.chunk",
                    created: 1700000000,
                    model: "gpt-4o",
                    choices: [
                      {
                        index: 0,
                        delta: { role: "assistant", content: null },
                        finish_reason: null,
                      },
                    ],
                  })}\n\n`,
                ),
              );
              if (mode === "with_text") {
                await Bun.sleep(10);
                controller.enqueue(
                  encoder.encode(
                    `data: ${JSON.stringify({
                      id: "cmpl-abort",
                      object: "chat.completion.chunk",
                      created: 1700000000,
                      model: "gpt-4o",
                      choices: [
                        {
                          index: 0,
                          delta: { content: "Hello partial output" },
                          finish_reason: null,
                        },
                      ],
                    })}\n\n`,
                  ),
                );
              }
              await Bun.sleep(5_000);
              controller.close();
            },
          }),
          { status: 200, headers: { "content-type": "text/event-stream" } },
        ),
    });

    const settledItems: SettlementItem[] = [];
    let notifySettled!: () => void;
    let settledPromise = new Promise<void>((resolve) => {
      notifySettled = resolve;
    });
    const fx = makeGatewayUnitFixture({ upstreamBaseUrl: `http://127.0.0.1:${srv.port}/v1` });
    const baseSubmit = fx.deps.settlementBatcher.submit.bind(fx.deps.settlementBatcher);
    const trackingBatcher: SettlementBatcher = {
      submit: async (item) => {
        settledItems.push(item);
        const res = await baseSubmit(item);
        notifySettled();
        return res;
      },
      drain: () => fx.deps.settlementBatcher.drain(),
    };
    const deps = { ...fx.deps, settlementBatcher: trackingBatcher };

    try {
      mode = "role_only";
      const ac1 = new AbortController();
      const res1 = await proxyInferenceRequest({
        deps,
        operation: "chat",
        request: new Request("http://gw.local/v1/chat/completions", {
          method: "POST",
          headers: { authorization: `Bearer ${TEST_RAW_KEY}`, "content-type": "application/json" },
          body: JSON.stringify({
            model: "gpt-4o",
            stream: true,
            messages: [{ role: "user", content: "hi" }],
          }),
          signal: ac1.signal,
        }),
      });
      expect(res1.status).toBe(200);
      const r1 = res1.body!.getReader();
      const first = await r1.read();
      expect(first.done).toBe(false);
      ac1.abort();
      await r1.cancel().catch(() => undefined);
      await settledPromise;
      expect(settledItems[0]?.status).toBe("SETTLED");
      expect(settledItems[0]?.outputTokens).toBe(0n);
      expect(settledItems[0]?.errorCode).toBe("client_aborted");

      settledPromise = new Promise<void>((resolve) => {
        notifySettled = resolve;
      });
      mode = "with_text";
      const ac2 = new AbortController();
      const res2 = await proxyInferenceRequest({
        deps,
        operation: "chat",
        request: new Request("http://gw.local/v1/chat/completions", {
          method: "POST",
          headers: { authorization: `Bearer ${TEST_RAW_KEY}`, "content-type": "application/json" },
          body: JSON.stringify({
            model: "gpt-4o",
            stream: true,
            messages: [{ role: "user", content: "hi" }],
          }),
          signal: ac2.signal,
        }),
      });
      expect(res2.status).toBe(200);
      const r2 = res2.body!.getReader();
      const dec = new TextDecoder();
      let buf = "";
      while (!buf.includes("Hello partial output")) {
        const next = await r2.read();
        if (next.done) break;
        buf += dec.decode(next.value, { stream: true });
      }
      ac2.abort();
      await r2.cancel().catch(() => undefined);
      await settledPromise;
      expect(settledItems[1]?.status).toBe("SETTLED");
      expect(settledItems[1]!.outputTokens!).toBeGreaterThan(0n);
      expect(settledItems[1]?.errorCode).toBe("client_aborted");
    } finally {
      fx.close();
      srv.stop(true);
    }
  });

  test("symptom: 402 member_allocation_exceeded uses Enterprise prefix and maps to permission_error instead of insufficient_quota", async () => {
    const fx = makeGatewayUnitFixture({ upstreamBaseUrl: "http://127.0.0.1:1/v1" });
    const memberUserId = "01960000-0000-7000-8000-000000000088";
    const memberKey = { ...fx.apiKeyRecord, memberUserId };
    await fx.quotaGuard.hydrateMemberAllocation({
      organizationId: memberKey.organizationId,
      userId: memberUserId,
      currency: "USD",
      allocatedAtoms: 1n,
      spentAtoms: 1n,
      allocationVersion: 1n,
      expiresAtMs: 0,
      revoked: false,
    });
    const deps = {
      ...fx.deps,
      apiKeyCache: {
        ...fx.deps.apiKeyCache,
        get: async (h: string) => (h === TEST_KEY_HASH ? memberKey : null),
      },
    };
    try {
      const chatRes = await proxyInferenceRequest({
        deps,
        operation: "chat",
        request: new Request("http://gw.local/v1/chat/completions", {
          method: "POST",
          headers: { authorization: `Bearer ${TEST_RAW_KEY}`, "content-type": "application/json" },
          body: JSON.stringify({ model: "gpt-4o", messages: [{ role: "user", content: "hi" }] }),
        }),
      });
      expect(chatRes.status).toBe(402);
      const chatBody = (await chatRes.json()) as {
        error: { type: string; code: string; message: string };
      };
      expect(chatBody.error.type).toBe("insufficient_quota");
      expect(chatBody.error.code).toBe("member_allocation_exceeded");
      expect(chatBody.error.message).toBe("Member allocation exceeded or inactive");

      const msgRes = await proxyInferenceRequest({
        deps,
        operation: "messages",
        request: new Request("http://gw.local/v1/messages", {
          method: "POST",
          headers: { "x-api-key": TEST_RAW_KEY, "content-type": "application/json" },
          body: JSON.stringify({
            model: "gpt-4o",
            max_tokens: 16,
            messages: [{ role: "user", content: "hi" }],
          }),
        }),
      });
      expect(msgRes.status).toBe(402);
      const msgBody = (await msgRes.json()) as {
        type: string;
        error: { type: string; code: string; message: string };
      };
      expect(msgBody.error.type).toBe("billing_error");
      expect(msgBody.error.code).toBe("member_allocation_exceeded");
      expect(msgBody.error.message).toBe("Member allocation exceeded or inactive");
    } finally {
      fx.close();
    }
  });

  test("symptom: GET /v1/models omits normalized capabilities and pricing unit per_token, and gateway omits security headers", async () => {
    const fx = makeGatewayUnitFixture({ upstreamBaseUrl: "http://127.0.0.1:1/v1" });
    const summary = buildPublicPricingSummary({
      plan: fx.snapshot.pricingPlan,
      currencyDecimals: fx.snapshot.currencyDecimals,
      modelPublicId: fx.model.publicId,
      operations: ["chat"],
      currency: "USD",
      ratedAtIso: "2026-06-01T00:00:00.000Z",
      organizationId: fx.apiKeyRecord.organizationId,
    });
    expect(summary?.unit).toBe("per_token");
    fx.close();

    const mockDb = (async (strings: TemplateStringsArray) => {
      const q = strings.join("?");
      if (q.includes("FROM public.api_keys")) {
        return [
          {
            id: "01960000-0000-7000-8000-000000000031",
            organization_id: "01960000-0000-7000-8000-000000000041",
            key_hash: TEST_KEY_HASH,
            key_prefix: "sk-test-",
            name: "rem-key",
            allowed_models: null,
            rpm_limit: null,
            tpm_limit: null,
            max_concurrency: null,
            spend_limit_atoms: null,
            spend_limit_window: null,
            enabled: true,
            expires_at: null,
            settlement_currency: "USD",
            min_balance_atoms: "0",
            org_max_concurrency: 100,
            org_disabled: false,
          },
        ];
      }
      if (q.includes("FROM public.models")) {
        return [
          {
            id: "01960000-0000-7000-8000-000000000001",
            public_id: "gpt-4o",
            display_name: "GPT-4o",
            provider_family: "openai",
            capabilities: ["chat", "responses", "embeddings"],
            allowed_operations: ["chat", "responses", "embeddings"],
            context_window: 128_000,
            max_output_tokens: 16_384,
            default_rpm_limit: null,
            default_tpm_limit: null,
            default_max_concurrency: null,
            enabled: true,
          },
        ];
      }
      if (q.includes("FROM public.currencies")) {
        return [{ code: "USD", decimals: 9 }];
      }
      if (q.includes("FROM public.price_versions")) {
        return [
          {
            id: "01960000-0000-7000-8000-000000000003",
            model_id: "01960000-0000-7000-8000-000000000001",
            operation: "*",
            side: "CUSTOMER",
            currency: "USD",
            basis: "PROVIDER_USAGE",
            rates: {
              input_tokens: { numerator: "2000", denominator: "1" },
              output_tokens: { numerator: "4000", denominator: "1" },
            },
            ceilings: {},
            pricing_spec: {},
            version: 1,
            source_digest: "b".repeat(64),
          },
        ];
      }
      return [];
    }) as unknown as SQL;

    const gw = createGatewayApp({
      db: mockDb,
      quotaGuard: createMemoryQuotaGuard(),
      config: loadGatewayConfig({
        DATABASE_URL: "postgres://u:p@127.0.0.1:5432/db",
        ENCRYPTION_KEYS: TEST_KEYRING,
        KEY_PEPPER: TEST_KEY_PEPPER,
      }),
    });
    try {
      await gw.deps.snapshotStore.reload();

      const modelsRes = await gw.app.fetch(
        new Request("http://gw.local/v1/models", {
          headers: { authorization: `Bearer ${TEST_RAW_KEY}` },
        }),
      );
      expect(modelsRes.status).toBe(200);
      expect(modelsRes.headers.get("x-content-type-options")).toBe("nosniff");
      expect(modelsRes.headers.get("cache-control")).toBe("no-store");
      const modelsBody = (await modelsRes.json()) as {
        data: Array<{ id: string; capabilities: string[]; pricing: { unit: string } | null }>;
      };
      expect(modelsBody.data[0]?.capabilities).toEqual(["text", "embedding"]);
      expect(modelsBody.data[0]?.pricing?.unit).toBe("per_token");

      const livezRes = await gw.app.fetch(new Request("http://gw.local/livez"));
      expect(livezRes.status).toBe(200);
      expect(livezRes.headers.get("x-content-type-options")).toBe("nosniff");
      expect(livezRes.headers.get("cache-control")).toBe("no-store");

      const notFoundRes = await gw.app.fetch(new Request("http://gw.local/nonexistent"));
      expect(notFoundRes.status).toBe(404);
      expect(notFoundRes.headers.get("x-content-type-options")).toBe("nosniff");
      expect(notFoundRes.headers.get("cache-control")).toBe("no-store");
    } finally {
      await gw.close();
    }
  });

  test("symptom: cross-protocol Messages stream over Chat upstream emits input_tokens 0 in message_start", async () => {
    const encoder = new TextEncoder();
    const srv = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(
                encoder.encode(
                  'data: {"id":"c1","object":"chat.completion.chunk","created":1,"model":"gpt-4o","choices":[{"index":0,"delta":{"role":"assistant","content":"hi"},"finish_reason":null}]}\n\n',
                ),
              );
              controller.enqueue(
                encoder.encode(
                  'data: {"id":"c1","object":"chat.completion.chunk","created":1,"model":"gpt-4o","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n',
                ),
              );
              controller.enqueue(
                encoder.encode(
                  'data: {"id":"c1","object":"chat.completion.chunk","created":1,"model":"gpt-4o","choices":[],"usage":{"prompt_tokens":33,"completion_tokens":4,"total_tokens":37}}\n\n',
                ),
              );
              controller.enqueue(encoder.encode("data: [DONE]\n\n"));
              controller.close();
            },
          }),
          { status: 200, headers: { "content-type": "text/event-stream" } },
        ),
    });
    const fx = makeGatewayUnitFixture({ upstreamBaseUrl: `http://127.0.0.1:${srv.port}/v1` });
    try {
      const res = await proxyInferenceRequest({
        deps: fx.deps,
        operation: "messages",
        request: new Request("http://gw.local/v1/messages", {
          method: "POST",
          headers: { "x-api-key": TEST_RAW_KEY, "content-type": "application/json" },
          body: JSON.stringify({
            model: "gpt-4o",
            max_tokens: 64,
            stream: true,
            messages: [{ role: "user", content: "Hello from Anthropic client" }],
          }),
        }),
      });
      expect(res.status).toBe(200);
      const sse = await res.text();
      const startMatch = /event: message_start\ndata: ([^\n]+)\n/.exec(sse);
      const deltaMatch = /event: message_delta\ndata: ([^\n]+)\n/.exec(sse);
      expect(startMatch).not.toBeNull();
      expect(deltaMatch).not.toBeNull();
      const startJson = JSON.parse(startMatch![1]!) as {
        message: { usage: { input_tokens: number } };
      };
      const deltaJson = JSON.parse(deltaMatch![1]!) as {
        usage: { input_tokens: number; output_tokens: number };
      };
      expect(startJson.message.usage.input_tokens).toBeGreaterThan(0);
      expect(deltaJson.usage.input_tokens).toBe(33);
      expect(deltaJson.usage.output_tokens).toBe(4);
    } finally {
      fx.close();
      srv.stop(true);
    }
  });
});
