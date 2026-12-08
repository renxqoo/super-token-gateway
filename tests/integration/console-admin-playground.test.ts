import { expect, test } from "bun:test";
import { createConsoleTestHarness } from "./helpers/console-harness.ts";

test.each([
  { stream: true, action: "streamGenerateContent", mime: "text/event-stream" },
  { stream: false, action: "generateContent", mime: "application/json" },
])(
  "symptom: admin Gemini $action forwards the stream selector as a native request field",
  async ({ stream, action, mime }) => {
    const requests: { path: string; body: unknown; apiKey: string | null }[] = [];
    const geminiReply = { candidates: [{ content: { parts: [{ text: "reply" }] } }] };
    const body = stream ? `data: ${JSON.stringify(geminiReply)}\n\n` : JSON.stringify(geminiReply);
    await using mock = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const url = new URL(request.url);
        requests.push({
          path: url.pathname + url.search,
          body: await request.json(),
          apiKey: request.headers.get("x-goog-api-key"),
        });
        return new Response(body, {
          headers: { "content-type": mime, "x-request-id": "playground-gemini" },
        });
      },
    });
    const harness = await createConsoleTestHarness({
      enableWorker: false,
      consoleConfigOverrides: { gatewayPublicUrl: mock.url.origin },
    });

    try {
      const admin = await harness.bootstrapAdmin();
      const contents = [{ role: "user", parts: [{ text: "Hello Gemini" }] }];
      const response = await fetch(harness.adminUrlHttp + "/admin/v1/playground/completions", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${admin.accessToken}`,
        },
        body: JSON.stringify({
          protocol: "gemini",
          model: "provider/model",
          api_key: "sk_local_mock",
          body: { contents, stream },
        }),
      });
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe(mime);
      expect(response.headers.get("x-request-id")).toBe("playground-gemini");
      expect(await response.text()).toBe(body);
      expect(requests).toEqual([
        {
          path: `/v1beta/models/provider%2Fmodel:${action}${stream ? "?alt=sse" : ""}`,
          body: { contents },
          apiKey: "sk_local_mock",
        },
      ]);
    } finally {
      await harness.close();
    }
  },
);

test.each([false, true])(
  "symptom: disconnecting a pending admin Playground request leaves the Gateway call open (stream=%s)",
  async (stream) => {
    const gatewayReceived = Promise.withResolvers<void>();
    const gatewayAborted = Promise.withResolvers<void>();
    const release = Promise.withResolvers<Response>();
    await using mock = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        await request.json();
        request.signal.addEventListener("abort", () => gatewayAborted.resolve(), { once: true });
        gatewayReceived.resolve();
        return release.promise;
      },
    });
    const harness = await createConsoleTestHarness({
      enableWorker: false,
      consoleConfigOverrides: { gatewayPublicUrl: mock.url.origin },
    });

    try {
      const admin = await harness.bootstrapAdmin();
      const controller = new AbortController();
      const infer = fetch(harness.adminUrlHttp + "/admin/v1/playground/completions", {
        method: "POST",
        body: JSON.stringify({
          protocol: "chat",
          model: "fixture",
          api_key: "sk_local_mock",
          body: { messages: [{ role: "user", content: "hello" }], stream },
        }),
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${admin.accessToken}`,
        },
        signal: controller.signal,
      });
      const cancellation = infer.then(
        () => null,
        (error: unknown) => (error instanceof Error ? error.name : null),
      );
      await gatewayReceived.promise;
      controller.abort();
      expect(await cancellation).toBe("AbortError");
      const withinDeadline = await Promise.race([
        gatewayAborted.promise.then(() => true),
        Bun.sleep(1000).then(() => false),
      ]);
      expect(withinDeadline).toBe(true);
    } finally {
      release.resolve(new Response("{}"));
      await harness.close();
    }
  },
);
