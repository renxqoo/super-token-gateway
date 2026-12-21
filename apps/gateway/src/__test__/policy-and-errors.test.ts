import { describe, expect, test } from "bun:test";
import { createMemoryQuotaGuard } from "@gateway/billing";
import type { SQL } from "bun";
import { createGatewayApp } from "../app.ts";
import { loadGatewayConfig } from "../config.ts";
import { decodeInferenceRequest } from "../inference/request.ts";
import { proxyInferenceRequest } from "../proxy.ts";
import {
  makeGatewayUnitFixture,
  TEST_KEY_HASH,
  TEST_KEY_PEPPER,
  TEST_KEYRING,
  TEST_RAW_KEY,
} from "./test-fixture.ts";

describe("Gateway content policies and malformed path regressions (H1, L3)", () => {
  test("H1: multipart bounds body size before FormData parsing and propagates redacted strings into multipartEntries", async () => {
    const fx = makeGatewayUnitFixture({
      upstreamBaseUrl: "http://127.0.0.1:1/v1",
      piiMode: "redact",
      maxBodyBytes: 4096,
      modelPublicId: "whisper-1",
    });
    try {
      const makeMultipartReq = async (form: FormData) => {
        const res = new Response(form);
        const ct = res.headers.get("content-type")!;
        const bytes = await res.arrayBuffer();
        return new Request("http://gw.local/v1/audio/transcriptions", {
          method: "POST",
          headers: { "content-type": ct },
          body: bytes,
        });
      };

      const bigForm = new FormData();
      bigForm.set("model", "whisper-1");
      bigForm.set("prompt", "x".repeat(6000));
      const bigReq = await makeMultipartReq(bigForm);
      await expect(
        decodeInferenceRequest({
          deps: fx.deps,
          request: bigReq,
          operation: "transcription",
          apiKey: fx.apiKeyRecord,
          snapshot: fx.snapshot,
        }),
      ).rejects.toMatchObject({ status: 413 });

      const piiForm = new FormData();
      piiForm.append("model", "whisper-1");
      piiForm.append("prompt", "Contact alice@example.com");
      piiForm.append("prompt", "Key sk-1234567890abcdefghijklmnop");
      piiForm.append("file", new File([new Uint8Array([1, 2, 3])], "clip.wav"));
      const decoded = await decodeInferenceRequest({
        deps: fx.deps,
        request: await makeMultipartReq(piiForm),
        operation: "transcription",
        apiKey: fx.apiKeyRecord,
        snapshot: fx.snapshot,
      });
      const promptValues = (decoded.multipartEntries ?? [])
        .filter(([k]) => k === "prompt")
        .map(([, v]) => String(v));
      expect(promptValues).toEqual(["Contact [REDACTED_EMAIL]", "Key [REDACTED_API_KEY]"]);
    } finally {
      fx.close();
    }
  });

  test("H1: streaming PII redacts split cross-chunk PII and response moderation webhook blocks unary & stream", async () => {
    const encoder = new TextEncoder();
    const modStages: string[] = [];
    let modBlockResponse = false;
    const modSrv = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const body = (await req.json()) as { stage: string; text: string };
        modStages.push(body.stage);
        if (body.stage === "response" && modBlockResponse) {
          return Response.json({
            action: "block",
            http_status: 400,
            rule_code: "mod_resp_blocked",
            message: "Blocked by response moderation",
          });
        }
        return Response.json({ action: "allow" });
      },
    });
    const upSrv = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const reqBody = (await req.json()) as { stream?: boolean };
        if (!reqBody.stream) {
          return Response.json({
            id: "cmpl-u",
            object: "chat.completion",
            created: 1,
            model: "gpt-4o",
            choices: [
              {
                index: 0,
                message: { role: "assistant", content: "Reply with bob@example.com" },
                finish_reason: "stop",
              },
            ],
            usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
          });
        }
        return new Response(
          new ReadableStream({
            async start(controller) {
              const parts = ["Email is ", "alice@", "example.com ", "for help."];
              for (const part of parts) {
                controller.enqueue(
                  encoder.encode(
                    `data: ${JSON.stringify({
                      id: "cmpl-s",
                      object: "chat.completion.chunk",
                      created: 1,
                      model: "gpt-4o",
                      choices: [{ index: 0, delta: { content: part }, finish_reason: null }],
                    })}\n\n`,
                  ),
                );
                await Bun.sleep(5);
              }
              controller.enqueue(
                encoder.encode(
                  'data: {"id":"cmpl-s","object":"chat.completion.chunk","created":1,"model":"gpt-4o","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n',
                ),
              );
              controller.enqueue(encoder.encode("data: [DONE]\n\n"));
              controller.close();
            },
          }),
          { status: 200, headers: { "content-type": "text/event-stream" } },
        );
      },
    });

    const fx = makeGatewayUnitFixture({
      upstreamBaseUrl: `http://127.0.0.1:${upSrv.port}/v1`,
      piiMode: "redact",
      moderationUrl: `http://127.0.0.1:${modSrv.port}/mod`,
    });
    try {
      const streamRes = await proxyInferenceRequest({
        deps: fx.deps,
        operation: "chat",
        request: new Request("http://gw.local/v1/chat/completions", {
          method: "POST",
          headers: { authorization: `Bearer ${TEST_RAW_KEY}`, "content-type": "application/json" },
          body: JSON.stringify({
            model: "gpt-4o",
            stream: true,
            messages: [{ role: "user", content: "hello" }],
          }),
        }),
      });
      expect(streamRes.status).toBe(200);
      const sseOut = await streamRes.text();
      expect(sseOut).not.toContain("alice@example.com");
      expect(sseOut).toContain("[REDACTED_EMAIL]");
      expect(modStages).toContain("response");

      modBlockResponse = true;
      const unaryBlocked = await proxyInferenceRequest({
        deps: fx.deps,
        operation: "chat",
        request: new Request("http://gw.local/v1/chat/completions", {
          method: "POST",
          headers: { authorization: `Bearer ${TEST_RAW_KEY}`, "content-type": "application/json" },
          body: JSON.stringify({
            model: "gpt-4o",
            messages: [{ role: "user", content: "hello" }],
          }),
        }),
      });
      expect(unaryBlocked.status).toBe(400);
      expect(await unaryBlocked.text()).toContain("mod_resp_blocked");

      const streamBlocked = await proxyInferenceRequest({
        deps: fx.deps,
        operation: "chat",
        request: new Request("http://gw.local/v1/chat/completions", {
          method: "POST",
          headers: { authorization: `Bearer ${TEST_RAW_KEY}`, "content-type": "application/json" },
          body: JSON.stringify({
            model: "gpt-4o",
            stream: true,
            messages: [{ role: "user", content: "hello" }],
          }),
        }),
      });
      expect(streamBlocked.status).toBe(400);
      expect(await streamBlocked.text()).toContain("mod_resp_blocked");
    } finally {
      fx.close();
      upSrv.stop(true);
      modSrv.stop(true);
    }
  });

  test("L3: GET /v1/models/:id returns 400 invalid_request on malformed percent-encoding", async () => {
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
      const res = await gw.app.fetch(
        new Request("http://gw.local/v1/models/%E0%A4%A", {
          headers: { authorization: `Bearer ${TEST_RAW_KEY}` },
        }),
      );
      expect(res.status).toBe(400);
      expect(await res.text()).toContain("invalid_request");
    } finally {
      await gw.close();
    }
  });
});
