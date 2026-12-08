import { expect, test } from "bun:test";
import { SmartRouter } from "@gateway/runtime";
import { selectInferenceRoutes } from "../inference/candidates.ts";
import { parseProviderPreferences } from "../inference/routing-extensions.ts";
import { resolveInferenceRoutingPolicy } from "../inference/routing-policy.ts";
import type { InferenceRequest } from "../inference/types.ts";
import { parseOrCreateTrace } from "../observability.ts";
import type { HydratedCandidate } from "../proxy-state.ts";
import {
  makeApiKey,
  makeBillingAccount,
  makeCandidate,
  makeConfig,
  makeFakeDeps,
  makeSnapshot,
} from "./proxy-fixture.ts";

function withSelection(candidates: HydratedCandidate[], run: (request: InferenceRequest) => void) {
  const billingAccount = makeBillingAccount("account", 4);
  const snap = makeSnapshot(1, [billingAccount], []);
  const model = {
    name: "fixture-model",
    operations: ["chat"],
    routing_strategy: "ROUND_ROBIN",
    enabled: true,
    max_output_tokens: 100,
  } as const satisfies InferenceRequest["model"];
  const deps = makeFakeDeps(snap, makeConfig());
  const { state } = deps;
  state.getHydratedCandidates(snap, model.name, "chat", false, () => candidates);
  try {
    run({
      c: {
        req: { raw: new Request("http://fixture.test"), query: () => undefined },
        json: (data, status = 200, headers = {}) => Response.json(data, { status, headers }),
      },
      requestId: crypto.randomUUID(),
      requestStart: performance.now(),
      trace: parseOrCreateTrace(undefined),
      key: makeApiKey("route-key", billingAccount.id),
      clientBody: {},
      multipartEntries: undefined,
      isMultipartOp: false,
      isStream: false,
      includeChatUsage: false,
      outputBound: 100,
      maxOutputBound: 100,
      initialChars: 0,
      firstByteDeadlineMs: null,
      maxStreamDurationMs: 1000,
      deps,
      state,
      snap,
      model,
      operation: "chat",
      billingAccount,
      routing: resolveInferenceRoutingPolicy(model, "chat"),
    });
  } finally {
    state.close();
    deps.transport.close();
  }
}

test("symptom: an unavailable ordered provider admits a provider outside the order with fallback disabled", () => {
  const disabled = {
    ...makeCandidate("disabled", "approved", "openai", "4"),
    channel_enabled: false,
  };
  const unlisted = makeCandidate("other", "elsewhere", "openai", "3");
  withSelection([disabled, unlisted], (request) => {
    request.providerPrefs = parseProviderPreferences({
      provider: { order: ["approved"], allow_fallbacks: false },
    });
    expect(() => selectInferenceRoutes(request)).toThrow(
      expect.objectContaining({ code: "no_route" }),
    );
    request.providerPrefs = parseProviderPreferences({
      provider: { order: ["approved"], allow_fallbacks: true },
    });
    const routes = selectInferenceRoutes(request);
    expect(routes.selected.map(({ route }) => route.channel_id)).toEqual([unlisted.channel_id]);
    routes.releaseAllPendingProbes();
  });
});

test("symptom: selecting only the primary leaves a discarded backup probe occupied", () => {
  const primary = makeCandidate("primary", "first", "openai", "5", 20);
  const backup = makeCandidate("backup", "both", "openai", "4", 10);
  withSelection([primary, backup], (request) => {
    let time = 0;
    request.deps.router = new SmartRouter({ failureThreshold: 1, baseOpenMs: 1, now: () => time });
    request.deps.router.recordFailure(backup.channel_id, "retryable");
    expect(request.deps.router.peekAvailable(backup.channel_id)).toBe(false);
    time = 2;
    request.providerPrefs = parseProviderPreferences({ provider: { allow_fallbacks: false } });
    const routes = selectInferenceRoutes(request);
    expect(routes.selected.map(({ route }) => route.channel_id)).toEqual([primary.channel_id]);
    routes.releaseAllPendingProbes();
    expect(request.deps.router.peekAvailable(backup.channel_id)).toBe(true);
  });
});

test("symptom: round robin ignores sticky affinity when the remembered channel is first in the catalog", () => {
  const first = makeCandidate("first", "first", "openai", "4");
  const second = makeCandidate("second", "second", "openai", "4");
  withSelection([first, second], (request) => {
    const initial = selectInferenceRoutes(request);
    expect(initial.selected[0]?.route.channel_id).toBe(first.channel_id);
    initial.releaseAllPendingProbes();
    request.stickyAffinity = {
      key: "fixture-session",
      fingerprint: false,
      hasExplicitCacheControl: false,
      extendedCacheTtl: false,
      estimatedInputTokens: 0,
    };
    request.state.setStickyChannel(request.stickyAffinity.key, first.channel_id);
    const overAgain = selectInferenceRoutes(request);
    expect(overAgain.selected[0]?.route.channel_id).toBe(first.channel_id);
    overAgain.releaseAllPendingProbes();
  });
});

test("symptom: requesting ZDR can select a channel with no declared retention policy", () => {
  const unverified = makeCandidate("unverified", "untagged", "openai", "1", 20);
  const verified = makeCandidate("verified", "tagged", "openai", "4", 10);
  verified.channel.routing_policy = { zdr: true };
  withSelection([unverified, verified], (request) => {
    request.providerPrefs = parseProviderPreferences({ provider: { zdr: true } });
    const selection = selectInferenceRoutes(request);
    expect(selection.selected.map(({ route }) => route.channel_id)).toEqual([verified.channel_id]);
    selection.releaseAllPendingProbes();
  });
});

test("symptom: throughput sorting picks the channel with the fastest first byte instead of highest token rate", () => {
  const lowDelay = makeCandidate("quick-start", "quick-start", "openai", "4");
  const highRate = makeCandidate("fast-generation", "fast-generation", "openai", "4");
  withSelection([lowDelay, highRate], (request) => {
    const { model, operation, deps, state } = request;
    deps.router.recordSuccess(lowDelay.channel_id, 10);
    deps.router.recordSuccess(highRate.channel_id, 500);
    state.recordProviderThroughput(model.name, operation, lowDelay.channel_id, 10, 1000);
    state.recordProviderThroughput(model.name, operation, highRate.channel_id, 100, 1000);
    for (const [sort, selected] of [
      ["latency", lowDelay],
      ["throughput", highRate],
    ] as const) {
      request.providerPrefs = parseProviderPreferences({ provider: { sort } });
      const routes = selectInferenceRoutes(request);
      expect(routes.selected[0]?.route.channel_id).toBe(selected.channel_id);
      routes.releaseAllPendingProbes();
    }
  });
});
