import { describe, expect, test } from "bun:test";
import { BillingError, type SettlementBatcher, type SettlementItemResult } from "@gateway/billing";
import { createRequestAccounting } from "../inference/accounting.ts";
import type { RequestContext } from "../inference/types.ts";
import { formatErrorResponse, proxyInferenceRequest } from "../proxy.ts";
import { makeGatewayUnitFixture, TEST_RAW_KEY } from "./test-fixture.ts";

describe("Gateway settlement, failover, and stream regressions (C1, C2, H2, H3)", () => {
  test("C1 & C2: PG settlement ERROR returns 503 (never 200 OK) and NEVER dispatches 2nd upstream candidate", async () => {
    let primaryHits = 0;
    let backupHits = 0;
    const srv1 = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => {
        primaryHits += 1;
        return Response.json({
          id: "chatcmpl-1",
          object: "chat.completion",
          created: 1700000000,
          model: "gpt-4o",
          choices: [
            { index: 0, message: { role: "assistant", content: "Hello" }, finish_reason: "stop" },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        });
      },
    });
    const srv2 = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => {
        backupHits += 1;
        return Response.json({
          id: "chatcmpl-2",
          object: "chat.completion",
          created: 1700000000,
          model: "gpt-4o",
          choices: [
            { index: 0, message: { role: "assistant", content: "Backup" }, finish_reason: "stop" },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        });
      },
    });

    const failingBatcher: SettlementBatcher = {
      submit: async (item) => ({
        requestId: item.requestId,
        chargeId: null,
        organizationId: item.organizationId,
        status: "ERROR",
        subDeductedAtoms: 0n,
        grantDeductedAtoms: 0n,
        cashDeductedAtoms: 0n,
        errorCode: "PG_PARTITION_MISSING",
        error: "No partition found for usage_charges",
      }),
      drain: async () => undefined,
    };

    const fx = makeGatewayUnitFixture({
      upstreamBaseUrl: `http://127.0.0.1:${srv1.port}/v1`,
      secondUpstreamBaseUrl: `http://127.0.0.1:${srv2.port}/v1`,
      batcher: failingBatcher,
    });
    try {
      const res = await proxyInferenceRequest({
        deps: fx.deps,
        operation: "chat",
        request: new Request("http://gw.local/v1/chat/completions", {
          method: "POST",
          headers: { authorization: `Bearer ${TEST_RAW_KEY}`, "content-type": "application/json" },
          body: JSON.stringify({ model: "gpt-4o", messages: [{ role: "user", content: "hi" }] }),
        }),
      });
      expect(res.status).toBe(503);
      expect(await res.text()).toContain("PG_PARTITION_MISSING");
      expect(primaryHits).toBe(1);
      expect(backupHits).toBe(0);
    } finally {
      fx.close();
      srv1.stop(true);
      srv2.stop(true);
    }
  });

  test("C1: streaming PG settlement failure emits SSE error frame instead of clean [DONE]", async () => {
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
                  'data: {"id":"cmpl-1","object":"chat.completion.chunk","created":1,"model":"gpt-4o","choices":[{"index":0,"delta":{"role":"assistant","content":"Hello "},"finish_reason":null}]}\n\n',
                ),
              );
              await Bun.sleep(20);
              controller.enqueue(
                encoder.encode(
                  'data: {"id":"cmpl-1","object":"chat.completion.chunk","created":1,"model":"gpt-4o","choices":[{"index":0,"delta":{"content":"world"},"finish_reason":"stop"}]}\n\n',
                ),
              );
              controller.enqueue(encoder.encode("data: [DONE]\n\n"));
              controller.close();
            },
          }),
          { status: 200, headers: { "content-type": "text/event-stream" } },
        ),
    });

    const failingBatcher: SettlementBatcher = {
      submit: async (item) => ({
        requestId: item.requestId,
        chargeId: null,
        organizationId: item.organizationId,
        status: "ERROR",
        subDeductedAtoms: 0n,
        grantDeductedAtoms: 0n,
        cashDeductedAtoms: 0n,
        errorCode: "PG_WRITE_FAILED",
        error: "Disk full",
      }),
      drain: async () => undefined,
    };

    const fx = makeGatewayUnitFixture({
      upstreamBaseUrl: `http://127.0.0.1:${srv.port}/v1`,
      batcher: failingBatcher,
    });
    try {
      const res = await proxyInferenceRequest({
        deps: fx.deps,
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
      expect(res.status).toBe(200);
      const sseText = await res.text();
      expect(sseText).toContain("PG_WRITE_FAILED");
      expect(sseText).not.toContain("data: [DONE]");
    } finally {
      fx.close();
      srv.stop(true);
    }
  });

  test("C2: settlement_timeout does NOT prematurely release Redis hold while batcher is still in-flight", async () => {
    let releaseBatcher!: () => void;
    const hangingBatcher: SettlementBatcher = {
      submit: () =>
        new Promise<SettlementItemResult>((resolve) => {
          releaseBatcher = () =>
            resolve({
              requestId: "r-to",
              chargeId: "chg-to",
              organizationId: "01960000-0000-7000-8000-000000000041",
              status: "COMMITTED",
              subDeductedAtoms: 0n,
              grantDeductedAtoms: 0n,
              cashDeductedAtoms: 100n,
            });
        }),
      drain: async () => undefined,
    };

    const fx = makeGatewayUnitFixture({
      upstreamBaseUrl: "http://127.0.0.1:1/v1",
      settlementTimeoutMs: 500,
      batcher: hangingBatcher,
    });
    try {
      const reqId = "01960000-0000-7000-8000-000000000077";
      const resv = await fx.quotaGuard.reserve({
        organizationId: fx.apiKeyRecord.organizationId,
        requestId: reqId,
        maxEstAtoms: 500n,
      });
      expect(resv.status).toBe("OK");
      if (resv.status !== "OK") return;

      const route = fx.snapshot.routesByModelId.get(fx.model.id)![0]!;
      const ctx: RequestContext = {
        requestId: reqId,
        apiKey: fx.apiKeyRecord,
        snapshot: fx.snapshot,
        decoded: {
          requestId: reqId,
          operation: "chat",
          isStream: false,
          clientBody: {},
          clientHeaders: new Headers(),
          rawModel: "gpt-4o",
          routing: {
            primaryModel: "gpt-4o",
            fallbackModels: [],
            strategy: "priority",
            enableThinking: false,
            providerPrefs: undefined,
          },
          estimatedInputTokens: 10,
          requestedOutputBound: 100,
          requiredOutputTokens: 0,
          reservationMeasurement: { estimatedInputTokens: 10 },
          startedAtMs: performance.now(),
        },
        primaryModel: fx.model,
        admitted: {
          lease: resv.lease,
          admittedAtMs: Date.now(),
          admittedAtIso: new Date().toISOString(),
          effectiveOutputBound: 100,
          maxEstAtoms: 500n,
          customerSnapshotsByModelId: new Map(),
          admittedModelIds: new Set([fx.model.id]),
          stopRenew: () => undefined,
        },
        clientSignal: new AbortController().signal,
        drainSignal: new AbortController().signal,
        handoffStreamLifecycle: () => undefined,
      };
      const accounting = createRequestAccounting(fx.deps, ctx);
      await expect(
        accounting.settleSuccess({
          candidate: {
            model: fx.model,
            route,
            channelKey: route.channel.keys[0]!,
          },
          usage: { input_tokens: "10", output_tokens: "5" },
          latencyMs: 10,
        }),
      ).rejects.toThrow(BillingError);

      const st = await fx.quotaGuard.inspectOrgState(fx.apiKeyRecord.organizationId);
      expect(st?.reservedAtoms).toBe(500n);
      expect(st?.holdsCount).toBe(1);
      releaseBatcher();
    } finally {
      fx.close();
    }
  });

  test("H2 & H3: relay stream enforces maxBodyBytes/client abort and in-stream client_error returns 400 without retry", async () => {
    const encoder = new TextEncoder();
    let backupHits = 0;
    const errStreamSrv = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(
                encoder.encode(
                  'event: error\ndata: {"type":"error","error":{"type":"invalid_request_error","message":"Bad tool definition"}}\n\n',
                ),
              );
              controller.close();
            },
          }),
          { status: 200, headers: { "content-type": "text/event-stream" } },
        ),
    });
    const backupSrv = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => {
        backupHits += 1;
        return new Response("ok", { status: 200 });
      },
    });
    const fxErr = makeGatewayUnitFixture({
      upstreamBaseUrl: `http://127.0.0.1:${errStreamSrv.port}`,
      secondUpstreamBaseUrl: `http://127.0.0.1:${backupSrv.port}`,
      preset: "anthropic",
      modelPublicId: "claude-sonnet",
      errorRules: [
        {
          path: "error.type",
          equals: "invalid_request_error",
          retry_kind: "client_error",
          message_path: "error.message",
        },
      ],
    });
    try {
      const res = await proxyInferenceRequest({
        deps: fxErr.deps,
        operation: "messages",
        request: new Request("http://gw.local/v1/messages", {
          method: "POST",
          headers: { "x-api-key": TEST_RAW_KEY, "content-type": "application/json" },
          body: JSON.stringify({
            model: "claude-sonnet",
            max_tokens: 128,
            stream: true,
            messages: [{ role: "user", content: "hi" }],
          }),
        }),
      });
      expect(res.status).toBe(400);
      expect(await res.text()).toContain("Bad tool definition");
      expect(backupHits).toBe(0);
      const st = await fxErr.quotaGuard.inspectOrgState(fxErr.apiKeyRecord.organizationId);
      expect(st?.reservedAtoms).toBe(0n);
      expect(st?.holdsCount).toBe(0);
    } finally {
      fxErr.close();
      errStreamSrv.stop(true);
      backupSrv.stop(true);
    }

    const hugeRelaySrv = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(encoder.encode(`data: {"audio":"${"a".repeat(6000)}"}\n\n`));
              controller.close();
            },
          }),
          { status: 200, headers: { "content-type": "text/event-stream" } },
        ),
    });
    const fxRelay = makeGatewayUnitFixture({
      upstreamBaseUrl: `http://127.0.0.1:${hugeRelaySrv.port}/v1`,
      maxBodyBytes: 4096,
      modelPublicId: "tts-1",
    });
    try {
      const res = await proxyInferenceRequest({
        deps: fxRelay.deps,
        operation: "speech",
        request: new Request("http://gw.local/v1/audio/speech", {
          method: "POST",
          headers: { authorization: `Bearer ${TEST_RAW_KEY}`, "content-type": "application/json" },
          body: JSON.stringify({
            model: "tts-1",
            input: "hello",
            voice: "alloy",
            stream_format: "sse",
          }),
        }),
      });
      expect(res.status).toBe(503);
      expect(await res.text()).toContain("size limit");
    } finally {
      fxRelay.close();
      hugeRelaySrv.stop(true);
    }

    const slowRelaySrv = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () =>
        new Response(
          new ReadableStream({
            async start(controller) {
              controller.enqueue(
                encoder.encode('data: {"type":"speech.audio.delta","audio":"aa"}\n\n'),
              );
              await Bun.sleep(5_000);
              controller.close();
            },
          }),
          { status: 200, headers: { "content-type": "text/event-stream" } },
        ),
    });
    const fxAbort = makeGatewayUnitFixture({
      upstreamBaseUrl: `http://127.0.0.1:${slowRelaySrv.port}/v1`,
      modelPublicId: "tts-1",
    });
    try {
      const abortCtrl = new AbortController();
      setTimeout(() => abortCtrl.abort(new Error("client_gone")), 30);
      const res = await proxyInferenceRequest({
        deps: fxAbort.deps,
        operation: "speech",
        request: new Request("http://gw.local/v1/audio/speech", {
          method: "POST",
          headers: { authorization: `Bearer ${TEST_RAW_KEY}`, "content-type": "application/json" },
          body: JSON.stringify({
            model: "tts-1",
            input: "hello",
            voice: "alloy",
            stream_format: "sse",
          }),
          signal: abortCtrl.signal,
        }),
      });
      expect(res.status).toBe(499);
    } finally {
      fxAbort.close();
      slowRelaySrv.stop(true);
    }

    const billing503 = formatErrorResponse(
      "chat",
      new BillingError("SETTLEMENT_ERROR", "pg failed", 503),
      "req-1",
    );
    expect(billing503.status).toBe(503);
  });

  test("R2-LOW-4: pre-first-byte drain short-circuits candidate retries with 503 gateway_draining and mid-stream drain emits gateway_draining SSE error frame", async () => {
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();
    let backupHits = 0;

    const slowPreFirstByteSrv = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () =>
        new Response(
          new ReadableStream({
            async start(controller) {
              await Bun.sleep(5_000);
              controller.close();
            },
          }),
          { status: 200, headers: { "content-type": "text/event-stream" } },
        ),
    });
    const backupSrv = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => {
        backupHits += 1;
        return Response.json({
          id: "chatcmpl-backup",
          object: "chat.completion",
          created: 1,
          model: "gpt-4o",
          choices: [
            { index: 0, message: { role: "assistant", content: "Backup" }, finish_reason: "stop" },
          ],
          usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 },
        });
      },
    });
    const fxPre = makeGatewayUnitFixture({
      upstreamBaseUrl: `http://127.0.0.1:${slowPreFirstByteSrv.port}/v1`,
      secondUpstreamBaseUrl: `http://127.0.0.1:${backupSrv.port}/v1`,
    });
    try {
      const reqPromise = proxyInferenceRequest({
        deps: fxPre.deps,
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
      await Bun.sleep(25);
      const drainDone = fxPre.deps.lifecycle.drain(0, 5_000);
      const preRes = await reqPromise;
      expect(await drainDone).toBe(true);
      expect(preRes.status).toBe(503);
      expect(await preRes.text()).toContain("gateway_draining");
      expect(backupHits).toBe(0);
      const preState = await fxPre.quotaGuard.inspectOrgState(fxPre.apiKeyRecord.organizationId);
      expect(preState?.reservedAtoms).toBe(0n);
      expect(preState?.holdsCount).toBe(0);
    } finally {
      fxPre.close();
      slowPreFirstByteSrv.stop(true);
      backupSrv.stop(true);
    }

    const midStreamSrv = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () =>
        new Response(
          new ReadableStream({
            async start(controller) {
              controller.enqueue(
                encoder.encode(
                  'data: {"id":"cmpl-drain","object":"chat.completion.chunk","created":1,"model":"gpt-4o","choices":[{"index":0,"delta":{"role":"assistant","content":"Hello partial "},"finish_reason":null}]}\n\n',
                ),
              );
              await Bun.sleep(5_000);
              controller.close();
            },
          }),
          { status: 200, headers: { "content-type": "text/event-stream" } },
        ),
    });

    let settledCount = 0;
    const fxMid = makeGatewayUnitFixture({
      upstreamBaseUrl: `http://127.0.0.1:${midStreamSrv.port}/v1`,
    });
    const baseSubmit = fxMid.deps.settlementBatcher.submit.bind(fxMid.deps.settlementBatcher);
    const trackingBatcher: SettlementBatcher = {
      submit: async (item) => {
        settledCount += 1;
        return baseSubmit(item);
      },
      drain: () => fxMid.deps.settlementBatcher.drain(),
    };
    const depsWithTracker = { ...fxMid.deps, settlementBatcher: trackingBatcher };
    try {
      const midRes = await proxyInferenceRequest({
        deps: depsWithTracker,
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
      expect(midRes.status).toBe(200);
      const reader = midRes.body!.getReader();
      const firstRead = await reader.read();
      expect(firstRead.done).toBe(false);
      let fullText = decoder.decode(firstRead.value, { stream: true });
      expect(fullText).toContain("Hello partial ");

      const drainDone = depsWithTracker.lifecycle.drain(0, 5_000);
      for (;;) {
        const next = await reader.read();
        if (next.done) break;
        fullText += decoder.decode(next.value, { stream: true });
      }
      fullText += decoder.decode();
      expect(await drainDone).toBe(true);
      expect(fullText).toContain("gateway_draining");
      expect(fullText).not.toContain("data: [DONE]");
      expect(settledCount).toBe(1);
      const midState = await fxMid.quotaGuard.inspectOrgState(fxMid.apiKeyRecord.organizationId);
      expect(midState?.reservedAtoms).toBe(0n);
      expect(midState?.holdsCount).toBe(0);
    } finally {
      fxMid.close();
      midStreamSrv.stop(true);
    }
  });
});
