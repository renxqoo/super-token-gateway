import type { AuthSchemeConfig } from "@gateway/ai";
import { expect, test } from "bun:test";
import { createHmac, createHash } from "node:crypto";
import { invokeInference, jsonBody, messagesOkBody } from "./proxy-response-harness.ts";
import { getBuiltinProvider } from "@gateway/plugin-engine";

test("real forwarded Chat and converted Messages preserve URL and the exact body authenticated by the chosen scheme", async () => {
  const seen: { url: URL; headers: Headers; body: Buffer }[] = [];
  let upstreamReply = jsonBody;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      seen.push({
        url: new URL(req.url),
        headers: req.headers,
        body: Buffer.from(await req.arrayBuffer()),
      });
      return new Response(upstreamReply, { headers: { "content-type": "application/json" } });
    },
  });
  try {
    for (const upstreamKind of ["openai", "anthropic"] as const) {
      const preset = getBuiltinProvider(upstreamKind)!.provider_config;
      const path = upstreamKind === "openai" ? "/v1/chat/completions" : "/v1/messages";
      upstreamReply = upstreamKind === "openai" ? jsonBody : messagesOkBody;
      for (const scheme of ["none", "query", "azure_key", "hmac_sha256", "aws_sigv4"] as const) {
        const customAuth: AuthSchemeConfig =
          scheme === "query"
            ? { scheme, param_name: "api_key" }
            : scheme === "azure_key"
              ? { scheme, default_api_version: "2025-01-01" }
              : scheme === "hmac_sha256"
                ? { scheme, signature_header: "x-fixture-hash", timestamp_header: "x-fixture-time" }
                : scheme === "aws_sigv4"
                  ? { scheme, service: "bedrock" }
                  : { scheme };
        const secret =
          scheme === "aws_sigv4"
            ? JSON.stringify({
                accessKeyId: "TESTID",
                secretAccessKey: "fixtureOnly",
                region: "us-east-1",
              })
            : "fixture-only";
        const upstreamServer = {
          baseUrl: "http://127.0.0.1:" + server.port + "/prefix",
          secret: secret,
        };
        const before = seen.length;
        const result = await invokeInference(upstreamReply, {
          upstreamServer,
          upstreamKind,
          upstreamConfig: {
            ...preset,
            auth: customAuth,
            endpoints: { chat: { path, query: { lane: "a b/1" } } },
          },
          fields: { messages: [{ role: "user", content: "你好 π" }] },
          upstreamModel: "actual-model",
        });
        expect(result.status, result.wire).toBe(200);
        expect(result.finalized).toEqual(["SETTLED"]);
        expect(seen.length).toBe(before + 1);
        const { url, headers, body } = seen.at(-1)!;
        expect(url.pathname).toBe("/prefix" + path);
        expect(url.searchParams.get("lane")).toBe("a b/1");
        expect(url.searchParams.get("api_key")).toBe(scheme === "query" ? "fixture-only" : null);
        expect(headers.get("api-key")).toBe(scheme === "azure_key" ? "fixture-only" : null);
        expect(JSON.parse(body.toString())).toMatchObject({ model: "actual-model" });
        expect(body.toString()).toContain("你好 π");
        if (upstreamKind === "anthropic") expect(JSON.parse(body.toString()).max_tokens).toBe(100);
        if (scheme === "hmac_sha256") {
          const ts = headers.get("x-fixture-time");
          const base =
            "POST\n" +
            url.pathname +
            url.search +
            "\n" +
            ts +
            "\n" +
            createHash("sha256").update(body).digest("hex");
          expect(headers.get("x-fixture-hash")).toBe(
            createHmac("sha256", secret).update(base).digest("hex"),
          );
        }
        if (scheme === "aws_sigv4") {
          expect(headers.get("authorization")).toContain("AWS4-HMAC-SHA256 Credential=TESTID/");
          expect(headers.get("x-amz-content-sha256")).toBe(
            createHash("sha256").update(body).digest("hex"),
          );
        }
        if (scheme === "azure_key") expect(url.searchParams.get("api-version")).toBe("2025-01-01");
      }
    }
  } finally {
    await server.stop(true);
  }
});

test("deferred authorization uses fallback route input, and grants a hold only after compatibility selection", async () => {
  const sent: { url: URL; body: { model: string; seed?: number } }[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      sent.push({
        url: new URL(req.url),
        body: (await req.json()) as { model: string; seed?: number },
      });
      return Response.json(JSON.parse(jsonBody));
    },
  });
  try {
    const upstreamServer = { baseUrl: "http://127.0.0.1:" + server.port, secret: "test-query" };
    const custom = {
      ...getBuiltinProvider("openai")!.provider_config,
      auth: { scheme: "query" as const, param_name: "test_key" },
    };
    for (const hasSeed of [false, true]) {
      const result = await invokeInference(jsonBody, {
        upstreamServer,
        upstreamConfig: custom,
        fields: hasSeed ? { seed: 9 } : {},
        requestPolicy: { blocked_parameters: ["seed"] },
        backupRequestPolicy: {},
      });
      expect(result.status, result.wire).toBe(200);
      expect([result.holds, result.finalized]).toEqual([1, ["SETTLED"]]);
      expect(sent.at(-1)!.url.searchParams.get("test_key")).toBe("test-query");
      expect(sent.at(-1)!.body.model).toBe(hasSeed ? "backup-model" : "test-chat");
      expect(sent.at(-1)!.body.seed).toBe(hasSeed ? 9 : undefined);
    }
    expect(sent.length).toBe(2);
  } finally {
    await server.stop(true);
  }
});

test("actual unary holds distinguish matched protocol estimates, mismatched usage, and cache-write ceilings", async () => {
  const wireBodies: string[] = [];
  const reply = {
    ...JSON.parse(jsonBody),
    usage: { prompt_tokens: 3, completion_tokens: 2, input_tokens: 3, output_tokens: 2 },
  };
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      wireBodies.push(await req.text());
      return Response.json(reply);
    },
  });
  try {
    const upstreamServer = { baseUrl: "http://127.0.0.1:" + server.port, secret: "fixture-only" };
    const base = getBuiltinProvider("openai")!.provider_config;
    for (const auth of [
      { scheme: "none" },
      { scheme: "query", param_name: "token" },
      { scheme: "hmac_sha256", timestamp_header: "x-fx-ts", signature_header: "x-fx-signature" },
    ] as const) {
      for (const [dialect, cache, declared] of [
        ["openai", false, false],
        ["anthropic", false, false],
        ["openai", true, false],
        ["openai", true, true],
      ] as const) {
        const rates = {
          input_tokens: { numerator: "1", denominator: "1" },
          ...(cache ? { cache_write_tokens: { numerator: "2", denominator: "1" } } : {}),
        };
        const result = await invokeInference(JSON.stringify(reply), {
          upstreamServer,
          upstreamConfig: {
            ...base,
            auth,
            usage_dialect: dialect,
            ...(declared && {
              usage_cache_partition: {
                hit_field: "prompt_tokens_details.cached_tokens",
                writes: { total_fields: ["prompt_tokens_details.cache_write_tokens"] },
              },
            }),
          },
          fields: { messages: [{ role: "user", content: "费用" }] },
          customerRates: rates,
        });
        expect(result.status, result.wire).toBe(200);
        const held = declared
          ? 2 * (Buffer.byteLength(wireBodies.at(-1)!) + 160)
          : cache
            ? 3000
            : dialect === "anthropic"
              ? 1000
              : Buffer.byteLength(wireBodies.at(-1)!) + 160;
        expect(result.requestedCustomerAtoms).toBe(String(held));
      }
    }
  } finally {
    await server.stop(true);
  }
});
