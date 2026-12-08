import { expect, test } from "bun:test";
import {
  GatewayError,
  UpstreamPreDispatchError,
  type FastUpstreamResult,
} from "@gateway/contracts";
import type { Operation } from "@gateway/ai/values";
import {
  executeAttempt,
  type AttemptExecution,
  type ResponseDiagnostics,
} from "../inference/attempt/execute.ts";
import type { HoldDisposition, RetryAttempt } from "../inference/attempt/host.ts";
import type { OutboundRequest } from "../inference/attempt/transport.ts";

type Harness = {
  events: string[];
  sent: { url: URL | null; request: OutboundRequest }[];
  cancelledBodies: number;
  input: AttemptExecution;
};

type HarnessOptions = {
  operation?: Operation;
  isStream?: boolean;
  respond?: () => Promise<FastUpstreamResult>;
  admitDispatch?: AttemptExecution["admitDispatch"];
  interrupted?: () => boolean;
  clientAborted?: boolean;
  lease?: boolean;
  errorRules?: unknown[];
  requireExecutionEvidence?: boolean;
};

const diagnostics: ResponseDiagnostics = {
  describeFailure: undefined,
  describeEventFailure: undefined,
  observeResponse() {},
  bodyLimit: 0,
  codePathDiagnostics: false,
  logDiagnostics: false,
};

function harness(options: HarnessOptions = {}): Harness {
  const events: string[] = [];
  const sent: Harness["sent"] = [];
  const state = { cancelledBodies: 0, unknownAttempt: false };
  const clientAbort = new AbortController();
  if (options.clientAborted) clientAbort.abort();
  const respond = options.respond ?? (async () => fastJson(200, {}));
  const record = (event: string) => () => {
    events.push(event);
  };
  const input = {
    request: {
      c: {
        req: { raw: { signal: clientAbort.signal } },
        json: (data: unknown, status?: number, headers?: Record<string, string>) =>
          Response.json(data, { status: status ?? 200, headers: headers ?? {} }),
      },
      deps: {
        config: { maxBodyBytes: 1 << 20 },
        metrics: {
          recordUpstreamError: (channel: string, kind: string) =>
            events.push(`metric:${channel}:${kind}`),
        },
        transport: { bufferedBody: () => undefined },
      },
      operation: options.operation ?? "chat",
      requestId: "req_1",
      trace: { traceId: "trace", traceparent: "00-trace-span-01" },
      isStream: options.isStream ?? false,
    },
    resources: {
      videoAdmissionRetained: false,
      setVideoAdmissionRetained: (retain: boolean) => events.push(`video_retained:${retain}`),
      quotaLost: () => false,
      interrupted: options.interrupted ?? (() => false),
      serverInterrupted: () => false,
      admissionError: () => new GatewayError(499, "client_aborted", "Client disconnected"),
      clearChannelLimit: record("clear_channel_limit"),
    },
    telemetry: {
      transportObserver: undefined,
      observeAttempt() {},
      setStage: (stage: string) => events.push(`stage:${stage}`),
      noteRoutingDispatch: (dispatch: string) => events.push(`dispatch:${dispatch}`),
      recordAttemptFailure: (code: string, kind?: string, _detail?: unknown, stage?: string) =>
        events.push(`failure:${code}:${kind}:${stage ?? "-"}`),
      setLatency: () => undefined,
      emitAccessLog: (status: number, code: string | null) => events.push(`log:${status}:${code}`),
    },
    accounting: {
      noteRejectedAttempt() {},
      get unknownAttempt() {
        return state.unknownAttempt;
      },
      setDispatched: (value: boolean) => events.push(`dispatched:${value}`),
      noteUnknownAttempt: () => {
        state.unknownAttempt = true;
        events.push("unknown_attempt");
      },
      finalizeHold: async (mode: HoldDisposition) => {
        events.push(`finalize:${mode}`);
        return true;
      },
      finishFailedRequest: async () => {
        events.push("finish_failed");
        return true;
      },
    },
    attempt: {
      aborted: false,
      hasPostDispatchGrace: false,
      onCancelRegister: () => () => undefined,
      enablePostDispatchClientAbortGrace: (ms: number) => events.push(`grace:${ms}`),
      finishExchange: record("finish_exchange"),
      dispose: record("dispose"),
      signal: () => new AbortController().signal,
    },
    candidate: { channel: { id: "ch_1", name: "primary" }, route: { upstream_model: "m" } },
    pricing: {},
    routing: {
      rejectedOutcome: (notExecuted = false) => (notExecuted ? "FAILED" : "UNKNOWN"),
      releaseBackups: record("release_backups"),
      channel: {
        succeed: record("channel_success"),
        fail: (kind: string, retryAfterMs?: number) =>
          events.push(`channel_failure:${kind}:${retryAfterMs ?? "-"}`),
        release: record("channel_release"),
      },
      holdChannel: () => {
        throw new Error("a non-streaming attempt never holds the channel");
      },
      recordDialFailure: record("dial_failure"),
      preDispatchError: (error: UpstreamPreDispatchError) =>
        new GatewayError(503, "upstream_unreachable", error.message),
    },
    prepared: {
      url: new URL("https://provider.test/v1/chat/completions"),
      headers: { "content-type": "application/json" },
      body: '{"model":"m"}',
      mergedOverrides: { error_rules: options.errorRules ?? [] },
      streamFraming: { binary: false },
      resolvedProvider: { kind: "DECLARATIVE" },
      upstreamProtocol: "chat",
    },
    pluginSignal: new AbortController().signal,
    preRequestAudit: [],
    chars: undefined,
    authorizedImages: undefined,
    settle: async () => {
      throw new Error("settlement is not part of this contract");
    },
    startedAt: performance.now(),
    attemptTimeoutMs: 30_000,
    baseAttemptTimeoutMs: 30_000,
    unaryClientAbortGraceMs: 0,
    requireExecutionEvidence: options.requireExecutionEvidence ?? false,
    supplierRequiresEvidence: false,
    dispatch: options.lease
      ? {
          fetchFast: (request: OutboundRequest) => {
            sent.push({ url: null, request });
            return respond();
          },
          release: () => undefined,
        }
      : undefined,
    transport: {
      send: (url: URL, request: OutboundRequest) => {
        sent.push({ url, request });
        return respond();
      },
    },
    admitDispatch: options.admitDispatch ?? (() => undefined),
    afterHeaders: (status: number) => {
      events.push(`headers:${status}`);
      return diagnostics;
    },
  } as unknown as AttemptExecution;
  return {
    events,
    sent,
    get cancelledBodies() {
      return state.cancelledBodies;
    },
    input,
  };
}

function fastJson(status: number, body: unknown): FastUpstreamResult {
  return {
    fast: true,
    status,
    contentType: "application/json",
    headers: { "content-type": "application/json" },
    body: new TextEncoder().encode(JSON.stringify(body)),
  };
}

function streamedResponse(
  status: number,
  headers: Record<string, string>,
  body: string,
  onCancel: () => void,
): FastUpstreamResult {
  return {
    fast: false,
    response: new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(body));
        },
        cancel: onCancel,
      }),
      { status, headers },
    ),
  };
}

function isRetry(result: Response | RetryAttempt): result is RetryAttempt {
  return !(result instanceof Response);
}

test("a connect failure before dispatch is retryable as FAILED, records a dial failure and releases the probe without completing it", async () => {
  const run = harness({
    respond: () =>
      Promise.reject(new UpstreamPreDispatchError("upstream_connect", "connect refused")),
  });
  const result = await executeAttempt(run.input);
  expect(isRetry(result)).toBe(true);
  const retry = result as RetryAttempt;
  expect(retry.outcome).toBe("FAILED");
  expect(retry.error.code).toBe("upstream_unreachable");
  expect(run.sent).toHaveLength(1);
  expect(run.events).toContain("dial_failure");
  expect(run.events).toContain("channel_release");
  expect(run.events.filter((event) => event.startsWith("channel_failure"))).toEqual([]);
  expect(run.events).not.toContain("unknown_attempt");
  expect(run.events).toContain("dispatched:false");
  expect(run.events).toContain("dispatch:not_sent");
  expect(run.events).toContain("failure:upstream_connect:connect:pre_dispatch");
});

test("a capacity rejection before dispatch does not count as a dial failure", async () => {
  const run = harness({
    respond: () => Promise.reject(new UpstreamPreDispatchError("upstream_capacity", "pool full")),
  });
  const result = (await executeAttempt(run.input)) as RetryAttempt;
  expect(result.outcome).toBe("FAILED");
  expect(run.events).not.toContain("dial_failure");
  expect(run.events).toContain("metric:primary:upstream_capacity");
});

test("a transport failure after dispatch is UNKNOWN and reports a retryable channel failure", async () => {
  const run = harness({ respond: () => Promise.reject(new Error("socket reset")) });
  const result = await executeAttempt(run.input);
  expect(isRetry(result)).toBe(true);
  const retry = result as RetryAttempt;
  expect(retry.outcome).toBe("UNKNOWN");
  expect(retry.error.code).toBe("upstream_error");
  expect(run.sent).toHaveLength(1);
  expect(run.events).toContain("unknown_attempt");
  expect(run.events).toContain("channel_failure:retryable:-");
  expect(run.events).not.toContain("channel_release");
  expect(run.events).toContain("metric:primary:transport_interrupted");
  expect(run.events).not.toContain("dispatch:not_sent");
});

test.each([
  ["release", new UpstreamPreDispatchError("upstream_not_dispatched", "queued")],
  ["unknown", new Error("socket reset")],
] as const)(
  "an interrupted client finalizes the hold as %s depending on whether the request left the gateway",
  async (mode, failure) => {
    const run = harness({ respond: () => Promise.reject(failure), interrupted: () => true });
    await expect(executeAttempt(run.input)).rejects.toMatchObject({ code: "client_aborted" });
    expect(run.events).toContain(`finalize:${mode}`);
    expect(run.events).toContain("channel_release");
    expect(run.events).toContain("release_backups");
    expect(run.events).not.toContain("dial_failure");
  },
);

test("a host admission rejection returns its response without contacting the provider", async () => {
  const rejection = new Response("rejected", { status: 429 });
  const run = harness({ admitDispatch: () => Promise.resolve(rejection) });
  const result = await executeAttempt(run.input);
  expect(result).toBe(rejection);
  expect(run.sent).toHaveLength(0);
  expect(run.events).not.toContain("dispatched:true");
});

test("a channel that becomes unavailable before send fails over as FAILED without contacting the provider", async () => {
  const run = harness({
    admitDispatch: () => {
      throw new GatewayError(503, "no_route", "No healthy channel available for this model");
    },
  });
  const result = (await executeAttempt(run.input)) as RetryAttempt;
  expect(result.outcome).toBe("FAILED");
  expect(result.error.code).toBe("no_route");
  expect(run.sent).toHaveLength(0);
  expect(run.events).toContain("channel_release");
  expect(run.events).not.toContain("unknown_attempt");
});

test("a reserved dispatch lease carries the request instead of a fresh transport send", async () => {
  const run = harness({
    lease: true,
    respond: () => Promise.reject(new Error("socket reset")),
  });
  await executeAttempt(run.input);
  expect(run.sent).toHaveLength(1);
  expect(run.sent[0]!.url).toBeNull();
  expect(run.sent[0]!.request.body).toBe('{"model":"m"}');
  expect(run.sent[0]!.request.method).toBe("POST");
});

test("a retryable provider status returns a retry with the parsed Retry-After cooldown and cancels the unread body", async () => {
  let cancelled = 0;
  const run = harness({
    respond: async () =>
      streamedResponse(
        503,
        { "content-type": "application/json", "retry-after": "7" },
        "{}",
        () => {
          cancelled++;
        },
      ),
  });
  const result = (await executeAttempt(run.input)) as RetryAttempt;
  expect(result.outcome).toBe("UNKNOWN");
  expect(result.error.status).toBe(502);
  expect(result.error.code).toBe("upstream_error");
  expect(run.events).toContain("channel_failure:retryable:7000");
  expect(run.events).toContain("metric:primary:http_503");
  expect(run.events).not.toContain("channel_release");
  expect(cancelled).toBe(1);
});

test.each([
  ["overloaded", "FAILED"],
  ["server_error", "UNKNOWN"],
] as const)(
  "a provider 503 whose error type is %s is classified %s under a NOT_EXECUTED error rule",
  async (errorType, outcome) => {
    const run = harness({
      requireExecutionEvidence: true,
      errorRules: [
        {
          when_http_status: [503],
          path: "error.type",
          equals: "overloaded",
          execution: "NOT_EXECUTED",
          retry_kind: "retryable",
        },
      ],
      respond: async () => ({
        fast: true,
        status: 503,
        contentType: "application/json",
        headers: { "content-type": "application/json" },
        body: new TextEncoder().encode(JSON.stringify({ error: { type: errorType } })),
      }),
    });
    const result = (await executeAttempt(run.input)) as RetryAttempt;
    expect(result.outcome).toBe(outcome);
  },
);

test("a non-retryable provider status is returned to the client in its protocol format and ends the request", async () => {
  const run = harness({
    respond: async () => ({
      fast: true,
      status: 400,
      contentType: "application/json",
      headers: { "content-type": "application/json" },
      body: new TextEncoder().encode('{"error":"bad"}'),
    }),
  });
  const result = await executeAttempt(run.input);
  expect(result).toBeInstanceOf(Response);
  const response = result as Response;
  expect(response.status).toBe(400);
  expect(response.headers.get("x-request-id")).toBe("req_1");
  expect(await response.json()).toMatchObject({
    error: {
      code: "upstream_client_error",
      message: "Upstream rejected the request",
      request_id: "req_1",
    },
  });
  expect(run.events).toContain("finish_failed");
  expect(run.events).toContain("channel_release");
  expect(run.events).toContain("release_backups");
  expect(run.events).toContain("log:400:upstream_client_error");
});

test("a non-retryable provider status after the client disconnected is logged as 499 without a body", async () => {
  const run = harness({
    clientAborted: true,
    respond: async () => ({
      fast: true,
      status: 404,
      contentType: "application/json",
      headers: {},
      body: new Uint8Array(),
    }),
  });
  const response = (await executeAttempt(run.input)) as Response;
  expect(response.status).toBe(499);
  expect(run.events).toContain("log:499:client_aborted");
  expect(run.events).toContain("finish_failed");
});

test("a reviewed non-streaming operation rejects a non-JSON success body and cancels it", async () => {
  let cancelled = 0;
  const run = harness({
    respond: async () =>
      streamedResponse(200, { "content-type": "text/plain" }, "hello", () => {
        cancelled++;
      }),
  });
  await expect(executeAttempt(run.input)).rejects.toMatchObject({
    status: 502,
    code: "invalid_upstream",
  });
  expect(cancelled).toBe(1);
  expect(run.events).toContain("finish_exchange");
});

test("a video request that may have started upstream retains its admission until execution is disproved", async () => {
  const run = harness({
    operation: "videos",
    respond: async () => ({
      fast: true,
      status: 500,
      contentType: "application/json",
      headers: { "content-type": "application/json" },
      body: new TextEncoder().encode("{}"),
    }),
  });
  await executeAttempt(run.input);
  expect(run.events).toContain("video_retained:true");
  expect(run.events).not.toContain("video_retained:false");
});

test.each([false, true])(
  "symptom: a deadline expiring during final admission marks an unsent attempt UNKNOWN (stream=%s)",
  async (isStream) => {
    const admission = Promise.withResolvers<undefined>();
    const run = harness({ isStream, admitDispatch: () => admission.promise });
    const outcome = executeAttempt(run.input);
    Object.assign(run.input.attempt, { aborted: true, reason: new Error("attempt_timeout") });
    admission.resolve(undefined);

    const result = await outcome;
    expect(isRetry(result)).toBe(true);
    if (!isRetry(result)) throw new Error("Expected the attempted dispatch to fail");
    expect(result.outcome).toBe("FAILED");
    expect(result.error.code).toBe("upstream_timeout");
    expect(run.sent).toHaveLength(0);
    expect(run.events).not.toContain("unknown_attempt");
    expect(run.events.some((event) => event.startsWith("channel_failure:"))).toBe(false);
  },
);

test.each([false, true])(
  "an expired dispatch deadline holds even before the abort callback runs (stream=%s)",
  async (isStream) => {
    const run = harness({
      isStream,
      respond: async () => fastJson(503, { error: { message: "target should not be called" } }),
    });
    run.input.startedAt = performance.now() - run.input.attemptTimeoutMs - 10;
    const result = await executeAttempt(run.input);
    expect(result).toMatchObject({ outcome: "FAILED", error: { code: "upstream_timeout" } });
    expect(run.sent).toHaveLength(0);
    expect(run.events).not.toContain("unknown_attempt");
    expect(run.events.some((event) => event.startsWith("channel_failure:"))).toBe(false);
  },
);
