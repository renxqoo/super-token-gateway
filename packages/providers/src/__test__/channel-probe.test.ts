import { describe, expect, test } from "bun:test";
import { UpstreamPreDispatchError } from "@gateway/contracts";
import { fetchProviderBalance } from "../balance-probe.ts";
import {
  buildChannelProbeSpec,
  discoverChannelModels,
  joinProviderUrl,
  redactProbeErrorMessage,
  testChannelConnection,
} from "../channel-probe.ts";

function mockFetch(
  fn: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
): typeof fetch {
  return Object.assign(fn, { preconnect: fetch.preconnect });
}

describe("channel probe, model discovery, and balance probe", () => {
  test("testChannelConnection blocks private/metadata SSRF addresses by default and succeeds on authorized upstream", async () => {
    for (const blockedUrl of [
      "http://127.0.0.1:8080",
      "http://169.254.169.254/latest",
      "http://10.0.0.1:9000",
    ]) {
      let caught: unknown;
      try {
        await testChannelConnection({
          providerPreset: "openai",
          baseUrl: blockedUrl,
          secret: "sk-test",
          allowPrivateUpstream: false,
        });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(UpstreamPreDispatchError);
      expect((caught as UpstreamPreDispatchError).code).toBe("unsafe_upstream");
    }

    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        if (req.headers.get("authorization") !== "Bearer sk-valid") {
          return Response.json({ error: { message: "Invalid API key" } }, { status: 401 });
        }
        return Response.json({
          data: [
            { id: "gpt-4o", owned_by: "openai", context_length: 128000 },
            { id: "text-embedding-3-large", owned_by: "openai" },
          ],
        });
      },
    });
    try {
      const okRes = await testChannelConnection({
        providerPreset: "openai",
        baseUrl: server.url.origin,
        secret: "sk-valid",
        allowPrivateUpstream: true,
      });
      expect(okRes.ok).toBe(true);
      expect(okRes.http_status).toBe(200);
      expect(okRes.latency_ms).toBeGreaterThan(0);
      expect(okRes.models_count).toBe(2);

      const badRes = await testChannelConnection({
        providerPreset: "openai",
        baseUrl: server.url.origin,
        secret: "sk-wrong",
        allowPrivateUpstream: true,
      });
      expect(badRes.ok).toBe(false);
      expect(badRes.http_status).toBe(401);
      expect(badRes.error_code).toBe("upstream_http_401");
      expect(badRes.error_message).toBe("Invalid API key");
    } finally {
      server.stop(true);
    }
  });

  test("discoverChannelModels normalizes OpenAI-style and Gemini-style model lists", async () => {
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/v1/models") {
          return Response.json({
            data: [
              {
                id: "deepseek-reasoner",
                owned_by: "deepseek",
                context_window: 65536,
                max_output_tokens: 16384,
              },
              { id: "text-embedding-3-small", owned_by: "openai" },
            ],
          });
        }
        if (url.pathname === "/v1beta/models") {
          expect(req.headers.get("x-goog-api-key")).toBe("gem-secret");
          return Response.json({
            models: [
              {
                name: "models/gemini-2.5-pro",
                displayName: "Gemini 2.5 Pro",
                inputTokenLimit: 1_048_576,
                outputTokenLimit: 65_536,
                supportedGenerationMethods: ["generateContent"],
              },
            ],
          });
        }
        return new Response("Not Found", { status: 404 });
      },
    });
    try {
      const openaiModels = await discoverChannelModels({
        providerPreset: "deepseek",
        baseUrl: server.url.origin,
        secret: "sk-ds",
        allowPrivateUpstream: true,
      });
      expect(openaiModels).toHaveLength(2);
      expect(openaiModels[0]).toMatchObject({
        upstream_model_id: "deepseek-reasoner",
        suggested_public_id: "deepseek-reasoner",
        provider_family: "deepseek",
        context_window: 65536,
        max_output_tokens: 16384,
      });
      expect(openaiModels[0]!.capabilities).toContain("thinking");
      expect(openaiModels[1]!.capabilities).toEqual(["embeddings"]);

      const geminiModels = await discoverChannelModels({
        providerPreset: "gemini",
        baseUrl: server.url.origin,
        secret: "gem-secret",
        allowPrivateUpstream: true,
      });
      expect(geminiModels).toHaveLength(1);
      expect(geminiModels[0]).toMatchObject({
        upstream_model_id: "gemini-2.5-pro",
        suggested_public_id: "gemini-2.5-pro",
        display_name: "Gemini 2.5 Pro",
        provider_family: "gemini",
        context_window: 1_048_576,
        max_output_tokens: 65_536,
      });
    } finally {
      server.stop(true);
    }
  });

  test("fetchProviderBalance parses DeepSeek, OpenRouter, Moonshot, SiliconFlow, OneAPI, and cleanly reports unsupported providers", async () => {
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const path = new URL(req.url).pathname;
        if (path === "/user/balance") {
          return Response.json({
            is_available: true,
            balance_infos: [
              {
                currency: "CNY",
                total_balance: "123.45",
                granted_balance: "23.45",
                topped_up_balance: "100.00",
              },
            ],
          });
        }
        if (path === "/api/v1/credits") {
          return Response.json({ data: { total_credits: 50, total_usage: 12.25 } });
        }
        if (path === "/v1/users/me/balance") {
          return Response.json({
            data: { available_balance: 88.5, voucher_balance: 10, cash_balance: 78.5 },
          });
        }
        if (path === "/v1/user/info") {
          return Response.json({
            data: { totalBalance: "42.10", balance: "2.10", chargeBalance: "40.00" },
          });
        }
        if (path === "/api/user/self") {
          return Response.json({ success: true, data: { quota: 2_500_000 } });
        }
        return new Response("Not Found", { status: 404 });
      },
    });
    try {
      const ds = await fetchProviderBalance({
        providerPreset: "deepseek",
        baseUrl: server.url.origin,
        secret: "sk-ds",
        allowPrivateUpstream: true,
      });
      expect(ds.status).toBe("ok");
      expect(ds.currency).toBe("CNY");
      expect(ds.balance).toBe("123.45");
      expect(ds.balances).toEqual([
        { currency: "CNY", total: "123.45", granted: "23.45", topped_up: "100.00" },
      ]);

      const or = await fetchProviderBalance({
        providerPreset: "openrouter",
        baseUrl: server.url.origin,
        secret: "sk-or",
        allowPrivateUpstream: true,
      });
      expect(or.status).toBe("ok");
      expect(or.balances[0]).toEqual({ currency: "USD", total: "37.75", topped_up: "50" });

      const ms = await fetchProviderBalance({
        providerPreset: "moonshot",
        baseUrl: server.url.origin,
        secret: "sk-ms",
        allowPrivateUpstream: true,
      });
      expect(ms.status).toBe("ok");
      expect(ms.balances[0]).toEqual({
        currency: "CNY",
        total: "88.5",
        granted: "10",
        topped_up: "78.5",
      });

      const sf = await fetchProviderBalance({
        providerPreset: "siliconflow",
        baseUrl: server.url.origin,
        secret: "sk-sf",
        allowPrivateUpstream: true,
      });
      expect(sf.status).toBe("ok");
      expect(sf.balances[0]).toEqual({
        currency: "CNY",
        total: "42.10",
        granted: "2.10",
        topped_up: "40.00",
      });

      const oneApi = await fetchProviderBalance({
        providerPreset: "openai_compatible",
        baseUrl: server.url.origin,
        routingPolicy: { balance_probe: { path: "/api/user/self", format: "oneapi" } },
        secret: "sk-one",
        allowPrivateUpstream: true,
      });
      expect(oneApi.status).toBe("ok");
      expect(oneApi.balances[0]).toEqual({ currency: "USD", total: "5" });

      const unsupported = await fetchProviderBalance({
        providerPreset: "bedrock",
        baseUrl: "https://bedrock-runtime.us-east-1.amazonaws.com",
        secret: "{}",
        allowPrivateUpstream: false,
      });
      expect(unsupported.status).toBe("unsupported");
      expect(unsupported.balances).toEqual([]);
      expect(unsupported.currency).toBeNull();
    } finally {
      server.stop(true);
    }
  });

  test("symptom: balance-probe rejects unsafe custom paths and CRLF user_id before calling fetchImpl", async () => {
    let fetchCalls = 0;
    const guardFetch = mockFetch(async () => {
      fetchCalls += 1;
      throw new Error("fetchImpl must not be called for unsafe balance probe configs");
    });

    for (const unsafePath of [
      "//attacker.com/steal",
      "http://evil.com/x",
      "https://evil.com/x",
      "/api/../secret",
      "/api\\evil",
      "/api/user/self\r\nX-Injected: 1",
    ]) {
      let caught: unknown;
      try {
        await fetchProviderBalance({
          providerPreset: "openai_compatible",
          baseUrl: "https://api.example.com/v1",
          routingPolicy: { balance_probe: { path: unsafePath, format: "oneapi" } },
          secret: "sk-live-secret",
          allowPrivateUpstream: false,
          fetchImpl: guardFetch,
        });
      } catch (err) {
        caught = err;
      }
      expect(caught, unsafePath).toBeInstanceOf(UpstreamPreDispatchError);
      expect((caught as UpstreamPreDispatchError).code, unsafePath).toBe("unsafe_upstream");
    }

    for (const unsafeUserId of ["42\r\nX-Injected: 1", "42\n", "42\0evil", "\r\n"]) {
      let caught: unknown;
      try {
        await fetchProviderBalance({
          providerPreset: "openai_compatible",
          baseUrl: "https://api.example.com/v1",
          routingPolicy: {
            balance_probe: { path: "/api/user/self", format: "oneapi", user_id: unsafeUserId },
          },
          secret: "sk-live-secret",
          allowPrivateUpstream: false,
          fetchImpl: guardFetch,
        });
      } catch (err) {
        caught = err;
      }
      expect(caught, JSON.stringify(unsafeUserId)).toBeInstanceOf(UpstreamPreDispatchError);
      expect((caught as UpstreamPreDispatchError).code, JSON.stringify(unsafeUserId)).toBe(
        "unsafe_upstream",
      );
    }

    expect(fetchCalls).toBe(0);

    const capturedUserHeaders: (string | null)[] = [];
    const okControl = await fetchProviderBalance({
      providerPreset: "openai_compatible",
      baseUrl: "http://127.0.0.1:18080/v1",
      routingPolicy: {
        balance_probe: { path: "/api/user/self", format: "oneapi", user_id: "42" },
      },
      secret: "sk-live-secret",
      allowPrivateUpstream: true,
      fetchImpl: mockFetch(async (_url, init) => {
        capturedUserHeaders.push(new Headers(init?.headers).get("new-api-user"));
        return Response.json({ data: { quota: 1_000_000 } });
      }),
    });
    expect(okControl.status).toBe("ok");
    expect(okControl.balance).toBe("2");
    expect(capturedUserHeaders).toEqual(["42"]);
  });

  test("symptom: joinProviderUrl rejects origin escapes, backslashes, schemes, and control characters", () => {
    for (const unsafePath of [
      "//attacker.com/steal",
      "http://evil.com/x",
      "javascript:alert(1)",
      "/v1/models\\..\\secret",
      "/v1/models\r\nX-Injected: 1",
      "/v1/models\0tail",
    ]) {
      expect(
        () => joinProviderUrl("https://api.example.com/v1", unsafePath, false),
        unsafePath,
      ).toThrow(UpstreamPreDispatchError);
      expect(
        () => joinProviderUrl("https://api.example.com/v1", unsafePath, true),
        unsafePath,
      ).toThrow(UpstreamPreDispatchError);
    }
  });

  test("symptom: deepseek balance probe with /v1 base_url resolves origin-relative /user/balance", async () => {
    const requestedPaths: string[] = [];
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const pathname = new URL(req.url).pathname;
        requestedPaths.push(pathname);
        if (pathname === "/user/balance") {
          return Response.json({
            is_available: true,
            balance_infos: [{ currency: "CNY", total_balance: "99.50" }],
          });
        }
        return new Response("Not Found", { status: 404 });
      },
    });
    try {
      const result = await fetchProviderBalance({
        providerPreset: "deepseek",
        baseUrl: `${server.url.origin}/v1`,
        secret: "sk-ds",
        allowPrivateUpstream: true,
      });
      expect(requestedPaths).toEqual(["/user/balance"]);
      expect(result.status).toBe("ok");
      expect(result.balance).toBe("99.50");
      expect(result.currency).toBe("CNY");
    } finally {
      server.stop(true);
    }
  });

  test("symptom: redactProbeErrorMessage strips query-param secrets from error messages", () => {
    const secret = "sk-query+secret/123 key";
    const encoded = new URLSearchParams([["api_key", secret]]).toString();
    const rawMsg = `Fetch failed for https://api.example.com/v1/models?foo=1&${encoded}&bar=2 (key ${secret})`;
    const redacted = redactProbeErrorMessage(
      rawMsg,
      { scheme: "query", param_name: "api_key" },
      secret,
    );
    expect(redacted).not.toContain(secret);
    expect(redacted).not.toContain(encodeURIComponent(secret));
    expect(redacted).toContain("api_key=[REDACTED]");
    expect(redacted).toContain("foo=1");
    expect(redacted).toContain("bar=2");

    expect(redactProbeErrorMessage(rawMsg, { scheme: "bearer" }, secret)).toBe(rawMsg);
  });

  test("symptom: Azure buildChannelProbeSpec derives /openai/models instead of literal template path", () => {
    const spec = buildChannelProbeSpec({
      providerPreset: "azure",
      baseUrl: "https://my-resource.openai.azure.com",
      secret: "az-secret-key",
    });
    expect(spec).not.toBeNull();
    expect(spec!.url.origin).toBe("https://my-resource.openai.azure.com");
    expect(spec!.url.pathname).toBe("/openai/models");
    expect(spec!.url.searchParams.get("api-version")).toBe("2024-10-21");
    expect(spec!.url.href).not.toContain("${");
    expect(spec!.headers["api-key"]).toBe("az-secret-key");

    const dedupSpec = buildChannelProbeSpec({
      providerPreset: "azure",
      baseUrl: "https://my-resource.openai.azure.com/openai",
      secret: "az-secret-key",
    });
    expect(dedupSpec!.url.pathname).toBe("/openai/models");
  });

  test("symptom: testChannelConnection and fetchProviderBalance fail on truncated 2xx response streams", async () => {
    const truncatedFetch = mockFetch(async () => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"data":['));
          controller.error(new Error("truncated_2xx_stream"));
        },
      });
      return new Response(stream, { status: 200 });
    });

    const probeResult = await testChannelConnection({
      providerPreset: "openai",
      baseUrl: "http://127.0.0.1:18080",
      secret: "sk-test",
      allowPrivateUpstream: true,
      fetchImpl: truncatedFetch,
    });
    expect(probeResult.ok).toBe(false);
    expect(probeResult.http_status).toBeNull();
    expect(probeResult.error_code).toBe("probe_network_error");
    expect(probeResult.error_message).toContain("truncated_2xx_stream");

    const balanceResult = await fetchProviderBalance({
      providerPreset: "deepseek",
      baseUrl: "http://127.0.0.1:18080",
      secret: "sk-test",
      allowPrivateUpstream: true,
      fetchImpl: truncatedFetch,
    });
    expect(balanceResult.status).toBe("error");
    expect(balanceResult.balance).toBeNull();
    expect(balanceResult.error_message).toContain("truncated_2xx_stream");
  });

  test("symptom: balance-probe rejects null, empty string, false, and array for openrouter and oneapi instead of coercing to $0", async () => {
    for (const badCredits of [null, "", false, []]) {
      const res = await fetchProviderBalance({
        providerPreset: "openrouter",
        baseUrl: "http://127.0.0.1:18080",
        secret: "sk-or",
        allowPrivateUpstream: true,
        fetchImpl: mockFetch(async () => Response.json({ data: { total_credits: badCredits } })),
      });
      expect(res.status, `openrouter:${JSON.stringify(badCredits)}`).toBe("error");
      expect(res.balance, `openrouter:${JSON.stringify(badCredits)}`).toBeNull();
      expect(res.balances, `openrouter:${JSON.stringify(badCredits)}`).toEqual([]);
    }

    for (const badQuota of ["", null, false, []]) {
      const res = await fetchProviderBalance({
        providerPreset: "openai_compatible",
        baseUrl: "http://127.0.0.1:18080",
        routingPolicy: { balance_probe: { path: "/api/user/self", format: "oneapi" } },
        secret: "sk-one",
        allowPrivateUpstream: true,
        fetchImpl: mockFetch(async () => Response.json({ data: { quota: badQuota } })),
      });
      expect(res.status, `oneapi:${JSON.stringify(badQuota)}`).toBe("error");
      expect(res.balance, `oneapi:${JSON.stringify(badQuota)}`).toBeNull();
      expect(res.balances, `oneapi:${JSON.stringify(badQuota)}`).toEqual([]);
    }

    const zeroOpenRouter = await fetchProviderBalance({
      providerPreset: "openrouter",
      baseUrl: "http://127.0.0.1:18080",
      secret: "sk-or",
      allowPrivateUpstream: true,
      fetchImpl: mockFetch(async () =>
        Response.json({ data: { total_credits: 0, total_usage: 0 } }),
      ),
    });
    expect(zeroOpenRouter.status).toBe("ok");
    expect(zeroOpenRouter.balance).toBe("0");

    const zeroOneApi = await fetchProviderBalance({
      providerPreset: "openai_compatible",
      baseUrl: "http://127.0.0.1:18080",
      routingPolicy: { balance_probe: { path: "/api/user/self", format: "oneapi" } },
      secret: "sk-one",
      allowPrivateUpstream: true,
      fetchImpl: mockFetch(async () => Response.json({ data: { quota: 0 } })),
    });
    expect(zeroOneApi.status).toBe("ok");
    expect(zeroOneApi.balance).toBe("0");
  });
});
