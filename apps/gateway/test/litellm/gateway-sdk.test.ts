import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import type { Protocol } from "@gateway/kernel";
import type { createGatewayRuntime } from "../../src/index.ts";
import { registerGatewayFixture } from "../../../../tests/integration/gateway-fixture.ts";
import { withBuiltinProviderFixture } from "../../../../tests/integration/gateway-builtin-provider-fixture.ts";

registerGatewayFixture();

type Exchange = { path: string; status: number; requestId: string | null };

async function runSdk(
  runtime: ReturnType<typeof createGatewayRuntime>,
  key: string,
  journey: "smoke" | "agent" | "errors",
  cases: unknown[],
) {
  const exchanges: Exchange[] = [];
  const listener = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request, server) {
      const response = await runtime.fetchPublic(request, {
        getPeerAddress: () => server.requestIP(request)?.address,
      });
      exchanges.push({
        path: new URL(request.url).pathname,
        status: response.status,
        requestId: response.headers.get("x-request-id"),
      });
      return response;
    },
  });
  try {
    const client = Bun.spawn(
      [
        process.env.LITELLM_PYTHON ?? "python3",
        fileURLToPath(new URL("./sdk_client.py", import.meta.url)),
      ],
      {
        env: {
          PATH: process.env.PATH ?? "",
          LITELLM_LOCAL_MODEL_COST_MAP: "True",
          NO_PROXY: "127.0.0.1",
          PYTHONDONTWRITEBYTECODE: "1",
        },
        stdin: new Blob([
          JSON.stringify({ key, journey, cases, base_url: `http://127.0.0.1:${listener.port}/v1` }),
        ]),
        signal: AbortSignal.timeout(25_000),
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const [code, stdout, stderr] = await Promise.all([
      client.exited,
      new Response(client.stdout).text(),
      new Response(client.stderr).text(),
    ]);
    expect(code, stderr).toBe(0);
    return { report: JSON.parse(stdout.trim().split("\n").at(-1)!) as unknown, exchanges };
  } finally {
    await listener.stop(true);
  }
}

async function verifySettlements(
  runtime: ReturnType<typeof createGatewayRuntime>,
  exchanges: Exchange[],
  expectedRequests: number,
) {
  expect(exchanges).toHaveLength(expectedRequests);
  expect(new Set(exchanges.map(({ requestId }) => requestId)).size).toBe(expectedRequests);
  for (const { path, status, requestId } of exchanges) {
    expect(status, path).toBe(200);
    expect(requestId, path).toBeTruthy();
    const billing = await runtime.queries.getRequestBilling(requestId!);
    expect(billing.hold?.state, path).toBe("SETTLED");
    expect(billing.charge?.usage, path).toMatchObject({ output_tokens: "5" });
  }
  expect(await runtime.ledger.auditConservation()).toMatchObject({
    ok: true,
    open_holds: 0,
    unknown_holds: 0,
  });
}

test("LiteLLM SDK uses builtin mock providers through Chat, Responses, Messages and Gemini JSON/SSE", async () => {
  await withBuiltinProviderFixture(async ({ runtime, providers, key, addModel, requests }) => {
    const namedModels = new Map<
      string,
      { id: string; effort: string; nativeOperation?: "messages" | "gemini" }
    >([
      ["openai", { id: "gpt-5.2", effort: "low" }],
      ["anthropic", { id: "claude-sonnet-4-6", effort: "high", nativeOperation: "messages" }],
      ["gemini", { id: "gemini-3.8-flash", effort: "high", nativeOperation: "gemini" }],
    ]);
    const cases = [];
    for (const provider of providers) {
      const alias = `sdk-${provider}`;
      const output = `response from ${provider}`;
      const named = namedModels.get(provider);
      await addModel(
        alias,
        [{ provider, upstreamModel: named?.id ?? `sdk-mock-${provider}`, scenario: { output } }],
        named ? ["chat", "responses"] : ["chat"],
      );
      if (named?.nativeOperation) {
        await addModel(
          named.id,
          [{ provider, upstreamModel: named.id, scenario: { output } }],
          [named.nativeOperation],
        );
      }
      cases.push({
        alias,
        output,
        ...(named ? { effort: named.effort, responses: true } : {}),
        ...(named?.nativeOperation
          ? { native_operation: named.nativeOperation, native_model: named.id }
          : {}),
      });
    }
    const { report, exchanges } = await runSdk(runtime, key, "smoke", cases);
    expect(report).toEqual({ providers: 15, chat: 30, responses: 6, messages: 2, gemini: 2 });
    await verifySettlements(runtime, exchanges, 40);
    expect(requests.filter(({ path }) => path.startsWith("/anthropic/"))).toEqual(
      Array.from({ length: 6 }, () =>
        expect.objectContaining({
          body: expect.objectContaining({
            thinking: { type: "adaptive" },
            output_config: { effort: "high" },
          }),
        }),
      ),
    );
    expect(requests.filter(({ path }) => path.startsWith("/gemini/"))).toEqual(
      Array.from({ length: 6 }, () =>
        expect.objectContaining({
          body: expect.objectContaining({
            generationConfig: { maxOutputTokens: 32, thinkingConfig: { thinkingLevel: "HIGH" } },
          }),
        }),
      ),
    );
    expect(
      requests.filter(({ path, body }) => path.startsWith("/anthropic/") && body.stream === true),
    ).toHaveLength(3);
    expect(
      requests.filter(
        ({ path }) => path.startsWith("/gemini/") && path.endsWith(":streamGenerateContent"),
      ),
    ).toHaveLength(3);
    expect(requests.filter(({ path }) => path === "/openai/v1/responses")).toEqual([
      expect.objectContaining({
        body: expect.objectContaining({ reasoning: { effort: "low" } }),
      }),
      expect.objectContaining({
        body: expect.objectContaining({ reasoning: { effort: "low" }, stream: true }),
      }),
    ]);
  });
});

const representativeModels: Record<string, string[]> = {
  openai: ["gpt-5.2", "gpt-4.1", "o3"],
  openai_compatible: ["compatible-tool-model"],
  anthropic: ["claude-sonnet-4-6", "claude-opus-4-6", "claude-opus-5-5"],
  gemini: ["gemini-3.8-flash", "gemini-2.5-flash", "gemini-2.5-pro"],
  azure: ["gpt-4.1-azure-deployment"],
  bedrock: ["anthropic.claude-sonnet-4-6"],
  vertex: ["gemini-3.1-pro-preview"],
  deepseek: ["deepseek-chat"],
  ollama: ["qwen3:8b"],
  qwen: ["qwen-plus"],
  volcengine: ["doubao-seed-1-6-251015"],
  zhipu: ["glm-4.7"],
  moonshot: ["kimi-k2.5"],
  minimax: ["MiniMax-M3.1-Flash"],
  openrouter: ["openai/gpt-5.2"],
};

type AgentCase = { alias: string; protocol: Protocol; output: string; tool_failure?: boolean };

async function verifyAgentReport(
  runtime: ReturnType<typeof createGatewayRuntime>,
  key: string,
  cases: AgentCase[],
  expected: number,
) {
  const { report, exchanges } = await runSdk(runtime, key, "agent", cases);
  expect(report).toEqual(
    cases.flatMap(({ alias, protocol }) =>
      [false, true].map((stream) => ({ alias, protocol, stream })),
    ),
  );
  await verifySettlements(runtime, exchanges, expected);
}

test("LiteLLM Chat agents round-trip local tools in JSON and SSE across all builtin providers", async () => {
  await withBuiltinProviderFixture(async ({ runtime, key, addModel, providers, requestCount }) => {
    expect(Object.keys(representativeModels).sort()).toEqual([...providers].sort());
    const cases: AgentCase[] = [];
    for (const [provider, models] of Object.entries(representativeModels)) {
      for (const [index, upstreamModel] of models.entries()) {
        const alias = `agent-${provider}-${index}`;
        const output = `北京 17°C via ${upstreamModel}`;
        await addModel(alias, [
          { provider, upstreamModel, scenario: { weatherAgent: true, output, chunkBytes: 7 } },
        ]);
        cases.push({ alias, protocol: "chat", output });
      }
    }
    await verifyAgentReport(runtime, key, cases, 84);
    expect(requestCount()).toBe(84);
  });
});

test("LiteLLM agents return tool results through Responses, Claude Messages and Gemini GenerateContent", async () => {
  await withBuiltinProviderFixture(async ({ runtime, key, addModel, requestCount }) => {
    const cases: AgentCase[] = [];
    for (const [provider, upstreamModel, protocol] of [
      ["openai", "gpt-5.2", "responses"],
      ["anthropic", "claude-sonnet-4-6", "responses"],
      ["gemini", "gemini-3.8-flash", "responses"],
      ["anthropic", "claude-sonnet-4-6", "messages"],
      ["gemini", "gemini-3.8-flash", "gemini"],
    ] as const) {
      const alias =
        protocol === "responses" ? `agent-responses-${provider}` : `native-${upstreamModel}`;
      const output = `北京 17°C via ${upstreamModel}`;
      await addModel(
        alias,
        [{ provider, upstreamModel, scenario: { weatherAgent: true, output, chunkBytes: 7 } }],
        [protocol],
      );
      cases.push({ alias, protocol, output });
    }
    await verifyAgentReport(runtime, key, cases, 20);
    expect(requestCount()).toBe(20);
  });
});

test("LiteLLM Chat agent can report a local tool error and obtain a recovery response", async () => {
  await withBuiltinProviderFixture(async ({ runtime, key, addModel, requestCount }) => {
    const alias = "agent-weather-unavailable";
    await addModel(alias, [
      {
        provider: "anthropic",
        upstreamModel: "claude-sonnet-4-6",
        scenario: { weatherAgent: true },
      },
    ]);
    await verifyAgentReport(
      runtime,
      key,
      [{ alias, protocol: "chat", output: "Weather unavailable in 北京", tool_failure: true }],
      4,
    );
    expect(requestCount()).toBe(4);
  });
});

test("LiteLLM verifies public rejection, rate limits, provider faults and cross-provider failover", async () => {
  await withBuiltinProviderFixture(async ({ runtime, key, addModel, requests }) => {
    await addModel("fault-healthy", [
      {
        provider: "openai",
        upstreamModel: "fault-healthy-upstream",
        scenario: { output: "healthy" },
      },
    ]);
    await addModel("fault-tool-id", [
      {
        provider: "openai",
        upstreamModel: "fault-tool-id-upstream",
        scenario: { weatherAgent: true },
      },
    ]);
    await addModel("fault-rate-limit", [
      { provider: "openai", upstreamModel: "fault-rate-upstream", scenario: { status: 429 } },
    ]);
    await addModel("fault-client", [
      {
        provider: "anthropic",
        upstreamModel: "fault-client-upstream",
        scenario: { status: 400 },
      },
    ]);
    await addModel("fault-server", [
      { provider: "gemini", upstreamModel: "fault-server-upstream", scenario: { status: 503 } },
    ]);
    await addModel("fault-invalid-json", [
      {
        provider: "anthropic",
        upstreamModel: "fault-invalid-upstream",
        scenario: { malformed: true },
      },
    ]);
    await addModel("fault-timeout", [
      {
        provider: "gemini",
        upstreamModel: "fault-timeout-upstream",
        scenario: { headerDelayMs: 1500 },
        attemptTimeoutMs: 300,
      },
    ]);
    for (const [alias, status] of [
      ["fault-fallback-json", 503],
      ["fault-fallback-sse", 429],
    ] as const) {
      await addModel(alias, [
        {
          provider: "openai",
          upstreamModel: `${alias}-primary`,
          scenario: { status },
          priority: 10,
        },
        {
          provider: "anthropic",
          upstreamModel: `${alias}-backup`,
          scenario: { output: alias },
          priority: 5,
        },
      ]);
    }
    const { report, exchanges } = await runSdk(runtime, key, "errors", [
      { alias: "fault-healthy", bad_key: true },
      { alias: "fault-unknown" },
      { alias: "fault-healthy", max_tokens: -1 },
      { alias: "fault-tool-id", tool_mismatch: true },
      { alias: "fault-rate-limit" },
      { alias: "fault-client" },
      { alias: "fault-server" },
      { alias: "fault-invalid-json" },
      { alias: "fault-timeout" },
      {
        alias: "fault-fallback-json",
        fallback: true,
        stream: false,
        output: "fault-fallback-json",
      },
      { alias: "fault-fallback-sse", fallback: true, stream: true, output: "fault-fallback-sse" },
    ]);
    expect(report).toEqual([
      { alias: "fault-healthy", status: 401, code: "unauthorized" },
      { alias: "fault-unknown", status: 404, code: "model_not_found" },
      { alias: "fault-healthy", status: 400, code: "invalid_request" },
      { alias: "fault-tool-id", status: 400, code: "upstream_client_error" },
      { alias: "fault-rate-limit", status: 429, code: "upstream_rate_limited" },
      { alias: "fault-client", status: 400, code: "upstream_client_error" },
      { alias: "fault-server", status: 502, code: "upstream_error" },
      { alias: "fault-invalid-json", status: 502, code: "invalid_upstream_json" },
      { alias: "fault-timeout", status: 504, code: "upstream_timeout" },
      { alias: "fault-fallback-json", status: 200, finish: "stop" },
      { alias: "fault-fallback-sse", status: 200, finish: "stop" },
    ]);
    expect(exchanges.map(({ status }) => status)).toEqual([
      401, 404, 400, 200, 400, 429, 400, 502, 502, 504, 200, 200,
    ]);
    expect(requests.map(({ path, body }) => body.model ?? path)).toEqual([
      "fault-tool-id-upstream",
      "fault-tool-id-upstream",
      "fault-rate-upstream",
      "fault-client-upstream",
      "/gemini/v1beta/models/fault-server-upstream:generateContent",
      "fault-invalid-upstream",
      "/gemini/v1beta/models/fault-timeout-upstream:generateContent",
      "fault-fallback-json-primary",
      "fault-fallback-json-backup",
      "fault-fallback-sse-primary",
      "fault-fallback-sse-backup",
    ]);
    const states = [
      undefined,
      undefined,
      undefined,
      "SETTLED",
      "RELEASED",
      "RELEASED",
      "RELEASED",
      "RELEASED",
      "UNKNOWN",
      "UNKNOWN",
      "SETTLED",
      "SETTLED",
    ] as const;
    for (const [index, { requestId }] of exchanges.entries()) {
      expect(requestId, `exchange ${index}`).toBeTruthy();
      const state = states[index];
      const { hold, charge } = await runtime.queries.getRequestBilling(requestId!);
      expect(hold?.state, `exchange ${index}`).toBe(state);
      if (state === "SETTLED") {
        expect(charge?.usage).toMatchObject({ output_tokens: "5" });
      } else {
        expect(charge).toBeNull();
      }
      if (state === "UNKNOWN") {
        const resolution = await runtime.ledger.resolveRequest({
          request_id: requestId!,
          action: "RELEASE",
          actor: "fixture",
          reason: "Simulated upstream failure with no execution",
        });
        expect(resolution).toMatchObject({ state: "RELEASED" });
      }
    }
    expect(await runtime.ledger.auditConservation()).toMatchObject({
      ok: true,
      open_holds: 0,
      unknown_holds: 0,
    });
  });
});

test.each([true, false])(
  "A truncated stream reports partial content and respects estimated settlement=%s",
  async (estimatedSettlement) => {
    await withBuiltinProviderFixture(
      async ({ runtime, key, addModel, requestCount }) => {
        const alias = `fault-truncated-${estimatedSettlement}`;
        await addModel(alias, [
          {
            provider: "anthropic",
            upstreamModel: "fault-truncated-upstream",
            scenario: { truncate: true, output: "partial forecast", chunkBytes: 7 },
          },
        ]);
        const { report, exchanges } = await runSdk(runtime, key, "errors", [
          { alias, truncate: true },
        ]);
        expect(report).toEqual([
          { alias, status: 200, text: "partial forecast", errors: ["stream_truncated"] },
        ]);
        expect(requestCount()).toBe(1);
        expect(exchanges).toHaveLength(1);
        const requestId = exchanges[0]?.requestId;
        expect(requestId).toBeTruthy();
        const billing = await runtime.queries.getRequestBilling(requestId!);
        if (estimatedSettlement) {
          expect(billing.hold?.state).toBe("SETTLED");
          expect(billing.charge?.outcome).toBe("SETTLED");
          expect(BigInt(billing.charge!.customerAtoms)).toBeGreaterThan(0n);
          expect(BigInt(billing.charge!.customerAtoms)).toBeLessThanOrEqual(
            BigInt(billing.hold!.heldAtoms),
          );
        } else {
          expect(billing.hold?.state).toBe("UNKNOWN");
          expect(billing.charge).toBeNull();
          expect(
            await runtime.ledger.resolveRequest({
              request_id: requestId!,
              action: "RELEASE",
              actor: "fixture",
              reason: "Truncated fixture produced no confirmed completion",
            }),
          ).toMatchObject({ state: "RELEASED" });
        }
        expect(await runtime.ledger.auditConservation()).toMatchObject({
          ok: true,
          open_holds: 0,
          unknown_holds: 0,
        });
      },
      { streamEstimatedSettlement: estimatedSettlement },
    );
  },
);
