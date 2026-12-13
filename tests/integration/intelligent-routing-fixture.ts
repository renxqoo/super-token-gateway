import { upsertFixtureChannel } from "./helpers/channel-fixture.ts";
import { builtinAdapterVersionId } from "../fixtures/provider-adapters.ts";
import type { createGatewayRuntime } from "@gateway/gateway";
import { afterAll, beforeAll, expect } from "bun:test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SQL } from "bun";
import { SSEParser } from "@gateway/ai";
import { createDatabase, migrate } from "@gateway/ledger";
import type { GatewayConfig } from "@gateway/gateway";
import { createMockApp, type Scenario } from "../../apps/mock-providers/src/app.ts";
import { localInternalCredentials } from "../../scripts/local-internal-auth.ts";

const baseDbUrl = process.env.DATABASE_URL;
if (!baseDbUrl) throw new Error("DATABASE_URL is required");

const OPERATOR_TOKEN = "irch-admin-token-0123456789abcdef0000000000000";

async function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
    srv.on("error", reject);
  });
}

async function startEphemeralRedis(): Promise<{
  url: string;
  proc: ChildProcess;
  dir: string;
}> {
  const toolchainRedis = new URL("../../.local/toolchain/redis74/bin/redis-server", import.meta.url)
    .pathname;
  const redisBin =
    process.env.DURABILITY_REDIS_SERVER ??
    ((await Bun.file(toolchainRedis).exists())
      ? toolchainRedis
      : (Bun.which("redis-server") ?? "redis-server"));
  const port = await findFreePort();
  const dir = await mkdtemp(join(tmpdir(), "stg-irch-redis-"));
  const proc = spawn(
    redisBin,
    [
      "--bind",
      "127.0.0.1",
      "--port",
      String(port),
      "--dir",
      dir,
      "--save",
      "",
      "--appendonly",
      "no",
    ],
    { stdio: "ignore", env: { ...process.env, LANG: "C", LC_ALL: "C" } },
  );
  const url = `redis://127.0.0.1:${port}`;
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const client = new Bun.RedisClient(url, { connectionTimeout: 300, autoReconnect: false });
    try {
      if ((await client.send("PING", [])) === "PONG") return { url, proc, dir };
    } catch {
      await Bun.sleep(50);
    } finally {
      client.close();
    }
  }
  proc.kill("SIGTERM");
  await rm(dir, { recursive: true, force: true });
  throw new Error("Ephemeral Redis did not start in time");
}

export function createIntelligentRoutingFixture(prefix: string, withRedis = false) {
  const dbName = `gateway_${prefix}_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const adminUrl = new URL(baseDbUrl!);
  adminUrl.pathname = "/postgres";
  const targetUrl = new URL(baseDbUrl!);
  targetUrl.pathname = `/${dbName}`;

  let adminDb: SQL;
  let db: SQL;
  let redisProc: ChildProcess | null = null;
  let redisDir: string | null = null;
  let redisUrl = "";

  beforeAll(async () => {
    adminDb = createDatabase(adminUrl.toString(), 2);
    await adminDb.unsafe(`CREATE DATABASE ${dbName}`);
    db = createDatabase(targetUrl.toString(), 16);
    await migrate(db);
    if (withRedis) {
      const started = await startEphemeralRedis();
      redisUrl = started.url;
      redisProc = started.proc;
      redisDir = started.dir;
    }
  });

  afterAll(async () => {
    redisProc?.kill("SIGTERM");
    if (redisDir) await rm(redisDir, { recursive: true, force: true });
    await db?.close();
    if (adminDb) {
      await adminDb.unsafe(
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${dbName}' AND pid <> pg_backend_pid()`,
      );
      await adminDb.unsafe(`DROP DATABASE IF EXISTS ${dbName}`);
      await adminDb.close();
    }
  });

  return {
    get db() {
      return db;
    },
    get redisUrl() {
      return redisUrl;
    },
    makeConfig(overrides: Partial<GatewayConfig> = {}): GatewayConfig {
      return {
        mode: "gateway",
        host: "127.0.0.1",
        port: 0,
        internalHost: "127.0.0.1",
        internalPort: 0,
        databaseUrl: targetUrl.toString(),
        dbMaxConnections: 16,
        accessLog: false,
        keyPepper: "irch-pepper-secret-0123456789abcdef",
        encryptionKey: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
        internalCredentials: localInternalCredentials(OPERATOR_TOKEN),
        allowPrivateUpstreams: true,
        privateUpstreamCidrs: ["127.0.0.0/8"],
        trustedProxyCidrs: [],
        maxInFlight: 500,
        maxBodyBytes: 2 * 1024 * 1024,
        holdTtlMs: 30_000,
        attemptTimeoutMs: 4000,
        defaultFirstContentTimeoutMs: 4000,
        snapshotPollMs: 0,
        microBatchWindowMs: 2,
        microBatchMaxSize: 32,
        channelHealthFlushMs: 0,
        nodeHealthReportMs: 0,
        ...overrides,
      };
    },
  };
}

export async function internalCall(
  app: { fetch: (req: Request) => Response | Promise<Response> },
  method: string,
  path: string,
  body?: unknown,
  fixtureDb?: SQL,
): Promise<{ status: number; data: Record<string, unknown> }> {
  if (
    method === "PUT" &&
    path === "/internal/v1/channels" &&
    fixtureDb &&
    body &&
    typeof body === "object"
  ) {
    return upsertFixtureChannel(
      fixtureDb,
      (payload) => internalCall(app, method, path, payload),
      body as Record<string, unknown>,
    );
  }
  const res = await app.fetch(
    new Request(`http://internal.local${path}`, {
      method,
      headers: { authorization: `Bearer ${OPERATOR_TOKEN}`, "content-type": "application/json" },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    }),
  );
  return { status: res.status, data: (await res.json()) as Record<string, unknown> };
}

export type MockUpstream = {
  url: string;
  calls: () => number;
  stop: () => Promise<void>;
};

export function startMockUpstream(
  label: string,
  handler?: (req: Request, callNum: number) => Response | Promise<Response>,
): MockUpstream {
  let count = 0;
  const current =
    handler ??
    (async (req: Request) => {
      const url = new URL(req.url);
      if (url.pathname.endsWith("/models")) {
        return Response.json({ object: "list", data: [{ id: "m" }] });
      }
      const body = (await req.json().catch(() => ({}))) as { stream?: boolean };
      if (body.stream) {
        const sse = [
          `data: {"id":"x","object":"chat.completion.chunk","model":"m","choices":[{"index":0,"delta":{"role":"assistant"},"finish_reason":null}]}\n\n`,
          `data: {"id":"x","model":"m","choices":[{"index":0,"delta":{"content":"${label}"},"finish_reason":null}]}\n\n`,
          `data: {"id":"x","model":"m","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15}}\n\n`,
          `data: [DONE]\n\n`,
        ].join("");
        return new Response(sse, { headers: { "content-type": "text/event-stream" } });
      }
      return Response.json({
        id: "x",
        object: "chat.completion",
        model: "m",
        choices: [
          { index: 0, message: { role: "assistant", content: label }, finish_reason: "stop" },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      });
    });

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      count++;
      return current(req, count);
    },
  });

  return {
    url: server.url.origin,
    calls: () => count,
    stop: async () => {
      await server.stop(true);
    },
  };
}

export function flatFee(atoms: string) {
  return {
    basis: "REQUEST_COMPLETION" as const,
    rates: { requests: { numerator: atoms, denominator: "1" } },
    ceilings: { requests: "1" },
  };
}

export function tokenPrice(inputAtoms = "1", outputAtoms = "1", cachedAtoms?: string) {
  return {
    basis: "PROVIDER_USAGE" as const,
    rates: {
      input_tokens: { numerator: inputAtoms, denominator: "1" },
      output_tokens: { numerator: outputAtoms, denominator: "1" },
      ...(cachedAtoms ? { cached_input_tokens: { numerator: cachedAtoms, denominator: "1" } } : {}),
    },
    ceilings: {
      input_tokens: "100000",
      output_tokens: "10000",
      ...(cachedAtoms ? { cached_input_tokens: "100000" } : {}),
    },
  };
}

export async function waitUntil(
  check: () => boolean | Promise<boolean>,
  timeoutMs = 4000,
): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    if (await check()) return;
    await Bun.sleep(25);
  }
  throw new Error("Timed out waiting for condition");
}

const MOCK_CONTROL_TOKEN = "mock-agent-failover-token";

export const AGENT_TOOLS = [
  {
    type: "function",
    function: {
      name: "search_codebase",
      description: "Search gateway routing and ledger source files",
      parameters: {
        type: "object",
        properties: { query: { type: "string" }, scope: { type: "string" } },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_source_file",
      description: "Read a slice of a source file",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string" },
          start_line: { type: "integer" },
          end_line: { type: "integer" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "analyze_ledger_impact",
      description: "Estimate failover KV cache miss cost delta",
      parameters: {
        type: "object",
        properties: {
          context_tokens: { type: "integer" },
          cache_discount: { type: "number" },
          compare_modes: { type: "boolean" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "run_verification_suite",
      description: "Run integration verification suite",
      parameters: {
        type: "object",
        properties: { target: { type: "string" }, mode: { type: "string" } },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "generate_cost_report",
      description: "Generate final ledger cost report",
      parameters: {
        type: "object",
        properties: { include_ledger_audit: { type: "boolean" }, currency: { type: "string" } },
      },
    },
  },
];

export type MockProviderNode = {
  url: string;
  stats: ReturnType<typeof createMockApp>["stats"];
  kvCache: Map<string, number>;
  setScenario: (model: string, scenario: Scenario) => Promise<void>;
  setProbeStatus: (status: number) => Promise<void>;
  stop: () => Promise<void>;
};

export function startMockProviderNode(): MockProviderNode {
  const mock = createMockApp(MOCK_CONTROL_TOKEN);
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (req) => mock.app.fetch(req),
  });
  const url = `http://127.0.0.1:${server.port}`;
  const ctrl = (path: string, body: unknown) =>
    fetch(`${url}${path}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${MOCK_CONTROL_TOKEN}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    }).then(async (r) => {
      expect(r.status, await r.text()).toBe(200);
    });
  return {
    url,
    stats: mock.stats,
    kvCache: mock.kvCache,
    setScenario: (model, scenario) => ctrl("/__control/scenarios", { model, scenario }),
    setProbeStatus: (status) => ctrl("/__control/probe", { status }),
    stop: async () => {
      await server.stop(true);
    },
  };
}

export function makeUsdProviderPrice(
  side: "CUSTOMER" | "SUPPLIER",
  inputAtoms: string,
  cachedAtoms: string,
  outputAtoms: string,
) {
  return {
    side,
    currency: "USD",
    basis: "PROVIDER_USAGE",
    rates: {
      input_tokens: { numerator: inputAtoms, denominator: "1" },
      cached_input_tokens: { numerator: cachedAtoms, denominator: "1" },
      output_tokens: { numerator: outputAtoms, denominator: "1" },
    },
    ceilings: {
      input_tokens: "500000",
      cached_input_tokens: "500000",
      output_tokens: "16384",
    },
  };
}

export async function consumeChatStream(response: Response): Promise<{
  requestId: string;
  channel: string | null;
  text: string;
  toolCall: { id: string; name: string; arguments: string } | null;
  done: boolean;
  errorCode: string | null;
}> {
  const parser = new SSEParser();
  const reader = response.body!.getReader();
  let text = "";
  let toolId = "";
  let toolName = "";
  let toolArgs = "";
  let done = false;
  let errorCode: string | null = null;
  try {
    while (true) {
      const { value, done: eof } = await reader.read();
      if (eof) break;
      for (const frame of parser.feed(value)) {
        if (frame.data === "[DONE]") {
          done = true;
          continue;
        }
        const payload = JSON.parse(frame.data) as {
          error?: { code?: string };
          choices?: {
            delta?: {
              content?: string;
              tool_calls?: {
                id?: string;
                function?: { name?: string; arguments?: string };
              }[];
            };
          }[];
        };
        if (payload.error?.code) {
          errorCode = payload.error.code;
          continue;
        }
        const delta = payload.choices?.[0]?.delta;
        if (delta?.content) text += delta.content;
        const tc = delta?.tool_calls?.[0];
        if (tc) {
          if (tc.id) toolId = tc.id;
          if (tc.function?.name) toolName = tc.function.name;
          if (tc.function?.arguments) toolArgs += tc.function.arguments;
        }
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  return {
    requestId: response.headers.get("x-request-id")!,
    channel: response.headers.get("x-gateway-channel"),
    text,
    toolCall: toolName ? { id: toolId, name: toolName, arguments: toolArgs } : null,
    done,
    errorCode,
  };
}

export type ChargeLedgerRow = {
  request_id: string;
  channel_id: string;
  customer_atoms: string;
  supplier_cost_atoms: string;
  usage: Record<string, string>;
  outcome: string;
  customer_journal_id: string | null;
  supplier_journal_id: string | null;
};

export async function fetchChargeRow(db: SQL, requestId: string): Promise<ChargeLedgerRow> {
  const rows = await db<ChargeLedgerRow[]>`
    SELECT request_id::text, channel_id::text, customer_atoms::text, supplier_cost_atoms::text,
           usage, outcome, customer_journal_id::text, supplier_journal_id::text
    FROM public.billing_charges
    WHERE request_id = ${requestId}::uuid
  `;
  expect(rows).toHaveLength(1);
  return rows[0]!;
}

export const CACHE_429_NOT_EXECUTED_FIXTURE = {
  path: "error.code",
  equals: "rejected_before_generation",
  when_http_status: [429],
  execution: "NOT_EXECUTED",
  retry_kind: "rate_limit",
};

export async function seedRoutingProperty(
  runtime: ReturnType<typeof createGatewayRuntime>,
  routes: {
    upstream: ReturnType<typeof startMockUpstream>;
    cost: number;
    supplierCurrency?: string;
    unfunded?: boolean;
    rpm?: number;
    concurrency?: number;
    channelPolicy?: Record<string, unknown>;
    supplierPricing?: Record<string, unknown>;
    retryPolicy: Record<string, unknown>;
    adapterOverrides?: Record<string, unknown>;
  }[],
  adaptiveRouting?: Record<string, unknown>,
  routingStrategy = "WEIGHTED",
  customerCurrency: "USD" | "POINTS" = "USD",
) {
  const model = "retry-budget-" + crypto.randomUUID();
  const admin = async (path: string, body: unknown, method = "PUT") => {
    const result = await internalCall(
      runtime.internalApp,
      method,
      "/internal/v1" + path,
      body,
      runtime.db,
    );
    expect(result.status, JSON.stringify(result.data)).toBe(path === "/prices" ? 201 : 200);
    return result.data;
  };
  const customer = await admin("/billing-accounts", { name: model, currency: customerCurrency });
  await admin(
    "/wallets/" + customer.id + "/credits",
    {
      currency: customerCurrency,
      external_ref: customerCurrency === "POINTS" ? `points-order:${crypto.randomUUID()}` : model,
      amount_atoms: "1000000000",
      kind: "CASH",
    },
    "POST",
  );
  const key = await admin("/api-keys", { billing_account_id: customer.id, name: "retry-budget" });
  const account = await admin("/upstream-accounts", { name: model });
  for (const currency of new Set(routes.map((route) => route.supplierCurrency ?? "USD"))) {
    await admin(
      "/upstream-accounts/" + account.id + "/recharges",
      { currency, external_ref: model + currency, amount_atoms: "1000000000" },
      "POST",
    );
  }
  const price = await admin(
    "/prices",
    { currency: "USD", side: "CUSTOMER", ...flatFee("100") },
    "POST",
  );
  await admin("/models", {
    name: model,
    operations: ["chat"],
    max_output_tokens: 16,
    routing_strategy: routingStrategy,
    ...(adaptiveRouting ? { adaptive_routing: adaptiveRouting } : {}),
  });
  const channels: string[] = [];
  for (const [i, route] of routes.entries()) {
    const channel = await admin("/channels", {
      account_id: route.unfunded
        ? (await admin("/upstream-accounts", { name: model + "-unfunded" })).id
        : account.id,
      adapter_version_id: builtinAdapterVersionId("openai"),
      name: model + "-" + i,
      base_url: route.upstream.url + "/openai",
      api_key: "fixture",
      rpm: route.rpm ?? 100,
      concurrency: route.concurrency ?? 10,
      ...(route.channelPolicy ? { routing_policy: route.channelPolicy } : {}),
    });
    channels.push(String(channel.id));
    const supplier = await admin(
      "/prices",
      {
        currency: route.supplierCurrency ?? "USD",
        side: "SUPPLIER",
        ...(route.supplierPricing ?? flatFee(String(route.cost))),
      },
      "POST",
    );
    await admin("/routes", {
      model_name: model,
      channel_id: channel.id,
      upstream_model: "m",
      operation_allowlist: ["chat"],
      billing_price_id: price.id,
      cost_version_id: supplier.id,
      priority: routes.length - i,
      retry_policy: route.retryPolicy,
      ...(route.adapterOverrides ? { adapter_overrides: route.adapterOverrides } : {}),
    });
  }
  return {
    model,
    channels,
    apiKey: String(key.key),
    request: (
      fields: Record<string, unknown>,
      headers: Record<string, string>,
      signal?: AbortSignal,
    ) =>
      runtime.publicApp.fetch(
        new Request("http://gateway.local/v1/chat/completions", {
          method: "POST",
          ...(signal ? { signal } : {}),
          headers: {
            authorization: "Bearer " + key.key,
            "content-type": "application/json",
            ...headers,
          },
          body: JSON.stringify({
            model,
            messages: [{ role: "user", content: "hello" }],
            ...fields,
          }),
        }),
      ),
  };
}
