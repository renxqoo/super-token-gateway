import { expect, test } from "bun:test";
import { compileProviderBinding } from "../binding.ts";
import { planDeclarativeRequest } from "../plan.ts";
import { providerValidationSample } from "../probe.ts";
import { parseClientJson, stringifyExact } from "../protocol/json.ts";
import { isKnownRequestParameter } from "../protocol/request-policy.ts";
import { buildPlaygroundCurl } from "../protocol/playground.ts";
import { decodeRequest } from "../protocol/request.ts";
import {
  decodeProviderBinaryResponse,
  prepareProviderBinaryRequest,
} from "../provider/binary-response.ts";
import type {
  BinaryResponseConfig,
  BodyTransformRule,
  ProviderRequestRule,
} from "../provider/config.ts";
import { applyBodyTransforms, evaluateErrorRules, getAtPath } from "../provider/declarative.ts";
import { assertSafeRelativePath } from "../provider/guards.ts";
import { mergeOverridesForResolved } from "../provider/request-config.ts";
import {
  applyProviderRequestRules,
  compileProviderRequestRules,
} from "../provider/request-rules.ts";
import { prepareProviderPayload } from "../provider/request.ts";
import type { DeclarativeProvider } from "../provider/resolved.ts";
import { ModelError } from "../values/errors.ts";
import { type AuthSchemeConfig, operations } from "../values/vocabulary.ts";

function mulberry32(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 0x100000000;
  };
}

function pick<T>(rng: () => number, items: readonly T[]): T {
  return items[Math.floor(rng() * items.length)]!;
}

function randomizeCase(rng: () => number, text: string): string {
  return Array.from(text, (ch) => (rng() < 0.5 ? ch.toLowerCase() : ch.toUpperCase())).join("");
}

test("property: binary_response request preparation and response decoding agree under arbitrary request_transforms and casing (seed 20261214)", () => {
  const rng = mulberry32(20261214);
  const formats: Record<string, string> = {
    mp3: "audio/mpeg",
    wav: "audio/wav",
    flac: "audio/flac",
  };
  const formatKeys = Object.keys(formats);

  for (let i = 0; i < 60; i++) {
    const operation = pick(rng, ["speech", "music"] as const);
    const encoding = pick(rng, ["hex", "base64"] as const);
    const sameFormatPath = rng() < 0.4;
    const dropRequestFormat = rng() < 0.5;
    const dropConditionField = rng() < 0.5;
    const clientFormat = rng() < 0.8 ? pick(rng, formatKeys) : undefined;
    const expectedFormat = clientFormat ?? "mp3";

    const requestTransforms: BodyTransformRule[] = [];
    if (dropRequestFormat) requestTransforms.push({ op: "drop", path: "response_format" });
    if (dropConditionField) requestTransforms.push({ op: "drop", path: "input" });

    const binaryConfig: BinaryResponseConfig = {
      operation,
      when_request_strings: ["input"],
      when_request_absent: ["native_text"],
      data_path: "data.payload",
      encoding,
      request_format_path: "response_format",
      default_format: "mp3",
      upstream_format_path: sameFormatPath ? "response_format" : "audio.format",
      upstream_encoding_path: "output_format",
      reported_format_path: "meta.format",
      formats,
    };

    const provider: DeclarativeProvider = {
      source: "builtin",
      plugin_id: null,
      name: "bin-prop",
      version: "1.0.0",
      kind: "DECLARATIVE",
      config: {
        base_dialect: "openai_chat",
        usage_dialect: "openai",
        auth: { scheme: "bearer" },
        endpoints: { [operation]: { path: `/v1/${operation}` } },
        request_transforms: requestTransforms,
        binary_response: binaryConfig,
      },
    };
    const merged = mergeOverridesForResolved(provider, "m1");
    const clientBody: Record<string, unknown> = {
      model: "m1",
      input: "synthesize text",
      ...(clientFormat !== undefined && { response_format: randomizeCase(rng, clientFormat) }),
    };
    const before = structuredClone(clientBody);

    const prepared = prepareProviderPayload({
      resolved: provider,
      merged,
      operation,
      upstreamProtocol: null,
      upstreamModel: "m1",
      clientBody,
      isStream: false,
      canMutateClientBody: true,
    });

    expect(clientBody).toEqual(before);
    const writtenFormat = getAtPath(
      prepared.payload,
      binaryConfig.upstream_format_path!.split("."),
    );
    expect(writtenFormat).toBe(expectedFormat);
    expect(prepared.payload.output_format).toBe(encoding);

    const rawBytes = Buffer.from(`bytes-${i}`);
    const encoded = encoding === "hex" ? rawBytes.toString("hex") : rawBytes.toString("base64");
    const decoded = decodeProviderBinaryResponse(binaryConfig, operation, clientBody, {
      data: { payload: encoded },
      meta: { format: randomizeCase(rng, expectedFormat) },
    });
    expect(decoded).toEqual({ bytes: rawBytes, contentType: formats[expectedFormat]! });

    const wrongFormat = formatKeys.find((k) => k !== expectedFormat)!;
    expect(() =>
      decodeProviderBinaryResponse(binaryConfig, operation, clientBody, {
        data: { payload: encoded },
        meta: { format: wrongFormat },
      }),
    ).toThrow("Upstream returned invalid or mismatched binary response");

    for (const nonString of [123, true, {}, []]) {
      expect(() =>
        decodeProviderBinaryResponse(binaryConfig, operation, clientBody, {
          data: { payload: encoded },
          meta: { format: nonString },
        }),
      ).toThrow("Upstream returned invalid or mismatched binary response");
    }
  }

  const samePathPayload: Record<string, unknown> = { input: "hello", response_format: "WAV" };
  prepareProviderBinaryRequest(
    {
      operation: "speech",
      when_request_strings: ["input"],
      data_path: "audio",
      encoding: "hex",
      request_format_path: "response_format",
      default_format: "mp3",
      upstream_format_path: "response_format",
      formats: { mp3: "audio/mpeg", wav: "audio/wav" },
    },
    "speech",
    structuredClone(samePathPayload),
    samePathPayload,
  );
  expect(samePathPayload.response_format).toBe("wav");
});

test("property: binary_response disables payloadPreservesMetering so metered validation is never bypassed (seed 20261214)", () => {
  const rng = mulberry32(20261214);
  for (let i = 0; i < 30; i++) {
    const operation = pick(rng, ["speech", "music"] as const);
    const placement = pick(rng, ["provider", "channel", "route"] as const);
    const binary: BinaryResponseConfig = {
      operation,
      when_request_strings: ["input"],
      data_path: "audio",
      encoding: "hex",
      default_format: "mp3",
      upstream_encoding_path: "output_format",
      formats: { mp3: "audio/mpeg" },
    };
    const provider: DeclarativeProvider = {
      source: "builtin",
      plugin_id: null,
      name: "bin-meter",
      version: "1.0.0",
      kind: "DECLARATIVE",
      config: {
        base_dialect: "openai_chat",
        usage_dialect: "openai",
        auth: { scheme: "bearer" },
        endpoints: { [operation]: { path: `/v1/${operation}` } },
        ...(placement === "provider" && { binary_response: binary }),
      },
    };
    const binding = compileProviderBinding(provider, {
      baseUrl: "https://provider.example",
      upstreamModel: "m1",
      channelAdapterConfig: placement === "channel" ? { binary_response: binary } : undefined,
      routeAdapterOverrides: placement === "route" ? { binary_response: binary } : undefined,
      requestPolicy: undefined,
    });
    expect(binding.payloadPreservesMetering).toBe(false);

    const planned = planDeclarativeRequest({
      binding,
      signer: { staticHeader: () => null, async sign() {} },
      operation,
      clientBody: { model: "m1", input: "hello" },
      isStream: false,
      alreadyValidated: true,
    });
    expect(planned).not.toBeNull();
    const plannedBody = planned && "body" in planned ? planned.body : undefined;
    expect(typeof plannedBody).toBe("string");
    expect(JSON.parse(plannedBody as string).output_format).toBe("hex");
  }

  const corruptingBinary: BinaryResponseConfig = {
    operation: "speech",
    when_request_strings: ["input"],
    data_path: "audio",
    encoding: "hex",
    default_format: "mp3",
    upstream_encoding_path: "input",
    formats: { mp3: "audio/mpeg" },
  };
  const provider: DeclarativeProvider = {
    source: "builtin",
    plugin_id: null,
    name: "bin-conflict",
    version: "1.0.0",
    kind: "DECLARATIVE",
    config: {
      base_dialect: "openai_chat",
      usage_dialect: "openai",
      auth: { scheme: "bearer" },
      endpoints: { speech: { path: "/v1/speech" } },
      binary_response: corruptingBinary,
    },
  };
  const binding = compileProviderBinding(provider, {
    baseUrl: "https://provider.example",
    upstreamModel: "m1",
    channelAdapterConfig: undefined,
    routeAdapterOverrides: undefined,
    requestPolicy: undefined,
  });
  expect(binding.payloadPreservesMetering).toBe(false);
  expect(() =>
    planDeclarativeRequest({
      binding,
      signer: { staticHeader: () => null, async sign() {} },
      operation: "speech",
      clientBody: { model: "m1", input: "hello" },
      isStream: false,
      alreadyValidated: true,
    }),
  ).toThrow("Provider response encoding settings conflict");
});

test("property: prepareProviderPayload preserves clientBody under canMutateClientBody when applicable request_rules transform body (seed 20261214)", () => {
  const rng = mulberry32(20261214);
  for (let i = 0; i < 40; i++) {
    const useThinkingDisable = rng() < 0.5;
    const provider: DeclarativeProvider = {
      source: "builtin",
      plugin_id: null,
      name: "rule-preserve",
      version: "1.0.0",
      kind: "DECLARATIVE",
      config: {
        base_dialect: "openai_chat",
        usage_dialect: "openai",
        auth: { scheme: "bearer" },
        endpoints: { chat: { path: "/v1/chat/completions" } },
        model_profiles: {
          m1: {
            reasoning_by_protocol: {
              chat: { kind: "effort", can_disable: true, chat_disable_via: "thinking_disabled" },
            },
          },
        },
        request_rules: [
          {
            match: { operation: "chat" },
            body_transforms: [{ op: "set_default", path: "custom_flag", value: i }],
          },
        ],
      },
    };
    const merged = mergeOverridesForResolved(provider, "m1");
    const clientBody: Record<string, unknown> = {
      model: "m1",
      messages: [{ role: "user", content: `turn-${i}` }],
      ...(useThinkingDisable ? { reasoning_effort: "none" } : { temperature: 0.5 }),
    };
    const snapshot = structuredClone(clientBody);
    const prepared = prepareProviderPayload({
      resolved: provider,
      merged,
      operation: "chat",
      upstreamProtocol: "chat",
      upstreamModel: "m1",
      clientBody,
      isStream: false,
      canMutateClientBody: true,
    });
    expect(clientBody).toEqual(snapshot);
    expect(prepared.payload.custom_flag).toBe(i);
    if (useThinkingDisable) {
      expect(prepared.payload.thinking).toEqual({ type: "disabled" });
      expect(prepared.payload.reasoning_effort).toBeUndefined();
      expect(clientBody.reasoning_effort).toBe("none");
      expect(clientBody.thinking).toBeUndefined();
    }
  }
});

test("property: compileProviderRequestRules throws 502 provider_adapter_failed for any auth-header collision across all auth schemes", () => {
  const cases: { auth: AuthSchemeConfig; forbidden: string[] }[] = [
    { auth: { scheme: "bearer" }, forbidden: ["Authorization", "authorization", "AUTHORIZATION"] },
    {
      auth: { scheme: "header", header_name: "X-Vendor-Token" },
      forbidden: ["X-Vendor-Token", "x-vendor-token", "X-VENDOR-TOKEN"],
    },
    { auth: { scheme: "azure_key" }, forbidden: ["api-key", "API-Key"] },
    {
      auth: { scheme: "aws_sigv4", service: "bedrock" },
      forbidden: ["authorization", "x-amz-date"],
    },
    {
      auth: { scheme: "gcp_vertex_oauth" },
      forbidden: ["Authorization"],
    },
    {
      auth: {
        scheme: "hmac_sha256",
        signature_header: "X-Sig",
        timestamp_header: "X-Timestamp",
        key_id_header: "X-Key-Id",
      },
      forbidden: ["x-sig", "X-SIG", "x-timestamp", "X-Key-Id"],
    },
  ];
  for (const { auth, forbidden } of cases) {
    for (const header of forbidden) {
      const rules: ProviderRequestRule[] = [
        { match: { operation: "chat" }, headers: { [header]: "bad" } },
      ];
      let caught: unknown;
      try {
        compileProviderRequestRules(rules, auth);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(ModelError);
      expect((caught as ModelError).status).toBe(502);
      expect((caught as ModelError).code).toBe("provider_adapter_failed");
    }
    expect(
      compileProviderRequestRules(
        [{ match: { operation: "chat" }, headers: { "x-safe-feature": "on" } }],
        auth,
      ),
    ).toHaveLength(1);
  }
});

test("property: map_value with case_insensitive matches mixed-case map keys and inputs deterministically (seed 20261214)", () => {
  const rng = mulberry32(20261214);
  const canonicalKeys = ["alloy", "nova", "shimmer", "1280x720", "1920x1080"];
  for (let i = 0; i < 80; i++) {
    const map: Record<string, string> = {};
    for (const key of canonicalKeys) {
      map[randomizeCase(rng, key)] = `mapped_${key}`;
    }
    const chosen = pick(rng, canonicalKeys);
    const input = `  ${randomizeCase(rng, chosen)}  `;
    const out = applyBodyTransforms({ src: input }, [
      {
        op: "map_value",
        from: "src",
        to: "dst",
        case_insensitive: true,
        fallback: "none",
        map,
      },
    ]);
    expect(out.dst).toBe(`mapped_${chosen}`);
  }
});

test("property: array_all requires a non-empty array whose every object matches with exact numeric equality (seed 20261214)", () => {
  const rng = mulberry32(20261214);
  const rule = compileProviderRequestRules(
    [
      {
        match: { array_all: { path: "items", field: "kind", equals: "text" } },
        body_transforms: [{ op: "set_default", path: "matched", value: true }],
      },
    ],
    { scheme: "bearer" },
  );

  for (const invalid of [
    {},
    { items: null },
    { items: "text" },
    { items: 42 },
    { items: true },
    { items: { kind: "text" } },
    { items: [] },
    { items: [null] },
    { items: ["text"] },
    { items: [{ kind: "text" }, { kind: "image" }] },
  ]) {
    const res = applyProviderRequestRules(structuredClone(invalid), rule, "chat", "m1");
    expect(res.payload.matched, JSON.stringify(invalid)).toBeUndefined();
  }

  for (let i = 0; i < 40; i++) {
    const len = 1 + Math.floor(rng() * 5);
    const allMatch = rng() < 0.5;
    const items = Array.from({ length: len }, (_, idx) => ({
      kind: !allMatch && idx === len - 1 ? "image" : "text",
    }));
    const res = applyProviderRequestRules({ items }, rule, "chat", "m1");
    expect(res.payload.matched).toBe(allMatch ? true : undefined);
  }

  const exactNumRule = compileProviderRequestRules(
    [
      {
        match: { array_all: { path: "items", field: "id", equals: 9007199254740992 } },
        body_transforms: [{ op: "set_default", path: "matched", value: true }],
      },
    ],
    { scheme: "bearer" },
  );
  const exactMismatch = parseClientJson('{"items":[{"id":9007199254740993}]}') as Record<
    string,
    unknown
  >;
  expect(
    applyProviderRequestRules(exactMismatch, exactNumRule, "chat", "m1").payload.matched,
  ).toBeUndefined();
  const exactMatch = parseClientJson('{"items":[{"id":9007199254740992}]}') as Record<
    string,
    unknown
  >;
  expect(applyProviderRequestRules(exactMatch, exactNumRule, "chat", "m1").payload.matched).toBe(
    true,
  );
});

test("property: coerce_integer accepts only strict decimal numbers, emits safe non-negative-zero integers in bounds (seed 20261214)", () => {
  const rng = mulberry32(20261214);
  const rejectedInputs: unknown[] = [
    "0x10",
    "0b101",
    "0o77",
    "1e3",
    "1e30",
    "1E+20",
    "Infinity",
    "NaN",
    "",
    "   ",
    "12px",
    "9007199254740993",
    "-9007199254740993",
    Number.POSITIVE_INFINITY,
    Number.NaN,
    1e30,
    true,
    null,
    {},
    [],
  ];
  for (const input of rejectedInputs) {
    const out = applyBodyTransforms({ src: input }, [
      { op: "coerce_integer", from: "src", to: "dst" },
    ]);
    expect(out.dst, String(input)).toBeUndefined();
  }

  const exactUnsafe = parseClientJson('{"src":9007199254740993}') as Record<string, unknown>;
  expect(
    applyBodyTransforms(exactUnsafe, [{ op: "coerce_integer", from: "src", to: "dst" }]).dst,
  ).toBeUndefined();

  for (const negZeroCandidate of [-0.1, -0.4, "-0", "-0.1", "-0.4"]) {
    const out = applyBodyTransforms({ src: negZeroCandidate }, [
      { op: "coerce_integer", from: "src", to: "dst", round: true },
    ]);
    expect(out.dst).toBe(0);
    expect(Object.is(out.dst, -0)).toBe(false);
  }

  for (let i = 0; i < 80; i++) {
    const min = Math.floor((rng() - 0.5) * 40);
    const max = min + Math.floor(rng() * 60);
    const round = rng() < 0.5;
    const raw = (rng() - 0.5) * 200;
    const input = rng() < 0.5 ? raw : `  ${raw.toFixed(2)}  `;
    const out = applyBodyTransforms({ src: input }, [
      { op: "coerce_integer", from: "src", to: "dst", min, max, round },
    ]);
    const source = Number(input);
    const candidates = Array.from({ length: max - min + 1 }, (_, offset) => min + offset);
    const expected = candidates.find((candidate) => {
      if (round) return source >= candidate - 0.5 && source < candidate + 0.5;
      if (candidate > 0) return source >= candidate && source < candidate + 1;
      if (candidate < 0) return source <= candidate && source > candidate - 1;
      return Math.abs(source) < 1;
    });
    expect(out.dst, JSON.stringify({ input, round, min, max })).toBe(expected);
  }
});

test("property: clamp always outputs values within [min, max] including defaults and in-place overwrite=false (seed 20261214)", () => {
  const rng = mulberry32(20261214);
  for (let i = 0; i < 80; i++) {
    const min = Number(((rng() - 0.5) * 10).toFixed(2));
    const max = Number((min + rng() * 10).toFixed(2));
    const inPlace = rng() < 0.5;
    const hasInput = rng() < 0.7;
    const rawVal = (rng() - 0.5) * 40;
    const defVal = (rng() - 0.5) * 40;
    const rule: BodyTransformRule = {
      op: "clamp",
      path: "speed",
      ...(inPlace ? {} : { to: "voice.speed" }),
      min,
      max,
      default: defVal,
      overwrite: false,
    };
    const body: Record<string, unknown> = hasInput ? { speed: rawVal } : {};
    const out = applyBodyTransforms(body, [rule]);
    const written = getAtPath(out, inPlace ? ["speed"] : ["voice", "speed"]) as number;
    expect(typeof written).toBe("number");
    expect(written).toBeGreaterThanOrEqual(min);
    expect(written).toBeLessThanOrEqual(max);
  }

  const exactInBounds = parseClientJson('{"v":1.00000000000000000001}') as Record<string, unknown>;
  const clamped = applyBodyTransforms(exactInBounds, [{ op: "clamp", path: "v", min: 0, max: 2 }]);
  expect(stringifyExact(clamped)).toBe('{"v":1.00000000000000000001}');
});

test("property: move_to and rename conserve data across disjoint and overlapping ancestor/descendant paths (seed 20261214)", () => {
  const rng = mulberry32(20261214);
  const pathPairs: [string, string][] = [
    ["a", "a.nested"],
    ["a", "a.b.c"],
    ["a.nested", "a"],
    ["a.b.c", "a"],
    ["a.b", "a.b"],
    ["src.x", "dst.y"],
  ];

  for (let i = 0; i < 60; i++) {
    const [from, to] = pick(rng, pathPairs);
    const op = pick(rng, ["move_to", "rename"] as const);
    const value = pick(rng, ["hello", 42, true, { k: i }, [1, i]] as const);
    const body: Record<string, unknown> = {};
    const segments = from.split(".");
    let cur = body;
    for (let s = 0; s < segments.length - 1; s++) {
      const child: Record<string, unknown> = {};
      cur[segments[s]!] = child;
      cur = child;
    }
    cur[segments[segments.length - 1]!] = structuredClone(value);

    const out = applyBodyTransforms(body, [{ op, from, to, overwrite: true }]);
    expect(getAtPath(out, to.split(".")), `${op} ${from} -> ${to}`).toEqual(value);

    const fromSegs = from.split(".");
    const toSegs = to.split(".");
    const fromIsPrefixOfTo =
      fromSegs.length <= toSegs.length && fromSegs.every((seg, idx) => seg === toSegs[idx]);
    if (!fromIsPrefixOfTo) {
      expect(getAtPath(out, fromSegs), `${op} deleted ${from}`).toBeUndefined();
    }
  }

  const protectedTarget = applyBodyTransforms({ a: "old", b: "existing" }, [
    { op: "move_to", from: "a", to: "b", overwrite: false },
  ]);
  expect(protectedTarget).toEqual({ b: "existing" });

  const protectedPrefixTarget = applyBodyTransforms({ a: { b: "existing" } }, [
    { op: "move_to", from: "a", to: "a.b", overwrite: false },
  ]);
  expect(protectedPrefixTarget).toEqual({ a: { b: "existing" } });
});

test("property: evaluateErrorRules not_equals never fires on null or undefined and bounds regex inputs", () => {
  const rules = [
    { path: "base_resp.status_code", not_equals: 0, retry_kind: "retryable" as const },
  ];
  expect(evaluateErrorRules(200, {}, rules)).toBeNull();
  expect(evaluateErrorRules(200, { base_resp: {} }, rules)).toBeNull();
  expect(evaluateErrorRules(200, { base_resp: { status_code: null } }, rules)).toBeNull();
  expect(evaluateErrorRules(200, { base_resp: { status_code: 0 } }, rules)).toBeNull();
  expect(evaluateErrorRules(200, { base_resp: { status_code: 1002 } }, rules)).toMatchObject({
    retry_kind: "retryable",
    code: 1002,
  });
  const strError = evaluateErrorRules(200, { base_resp: { status_code: "ERR_PRIVATE" } }, rules);
  expect(strError?.retry_kind).toBe("retryable");
  expect(strError?.code).toBeUndefined();

  const regexRules = [{ path: "msg", regex: "boom", retry_kind: "retryable" as const }];
  expect(evaluateErrorRules(200, { msg: `${"a".repeat(4100)}boom` }, regexRules)).toBeNull();
  expect(evaluateErrorRules(200, { msg: "boom" }, regexRules)?.retry_kind).toBe("retryable");
});

test("property: assertSafeRelativePath rejects all raw or encoded traversal, backslash, and control escapes while preserving encoded_model slashes", () => {
  const malicious = [
    "/../secret",
    "/a/../b",
    "/%2e%2e/secret",
    "/%2E%2E/secret",
    "/.%2e/secret",
    "/%2e./secret",
    "/a/%2e/b",
    "/%5c/evil.test/x",
    "/%5C/evil.test/x",
    "/\\evil.test/x",
    "/a%00b",
    "/a%0ab",
    "/a%0db",
    "/a%1fb",
    "/a%7fb",
    "//evil.test/models",
    "https://evil.test/models",
    "/models#frag",
    "/\t/evil",
    "relative/no-slash",
  ];
  for (const path of malicious) {
    expect(() => assertSafeRelativePath(path), path).toThrow("Unsafe provider relative path");
  }

  for (const safe of [
    "/v1/models",
    "/v1beta/models/google%2Fgemini-2.5-flash:generateContent",
    "/v1/chat/completions?api-version=2024-10-21",
    "/v1/items/v1.2.3/status",
  ]) {
    expect(assertSafeRelativePath(safe)).toBe(safe);
  }
});

test("property: buildPlaygroundCurl escapes shell metacharacters in header names and non-placeholder values (seed 20261214)", () => {
  const rng = mulberry32(20261214);
  const payloads = [
    "$HOME",
    "Bearer $AWS_SECRET_ACCESS_KEY ok",
    "prefix $TOKEN",
    "$(id)",
    "`whoami`",
    'quote"here\\slash',
    "line1\r\nX-Evil: 1",
    "$123INVALID",
  ];
  for (let i = 0; i < 40; i++) {
    const badName = pick(rng, ["$HOME", "X-$USER", 'X-"Q"', "X-`id`"]);
    const badVal = pick(rng, payloads);
    const curl = buildPlaygroundCurl({
      url: "https://gw.example/v1/chat/completions",
      authHeaders: {
        authorization: "Bearer $GATEWAY_API_KEY",
        [badName]: badVal,
      },
      operation: "chat",
      model: "m1",
      userPrompt: `hi-${i}`,
    });
    expect(curl).toContain('-H "Authorization: Bearer $GATEWAY_API_KEY"');
    const headerLines = curl.match(/-H "((?:\\.|[^"\\])*)"/g) ?? [];
    for (const line of headerLines) {
      const inner = line.slice(4, -1);
      expect(inner).not.toMatch(/[\r\n]/);
      const colon = inner.indexOf(": ");
      const renderedName = inner.slice(0, colon);
      const renderedVal = inner.slice(colon + 2);
      expect(renderedName).not.toMatch(/(?<!\\)\$/);
      expect(renderedName).not.toMatch(/(?<!\\)`/);
      expect(renderedVal).not.toMatch(/(?<!\\)`/);
      expect(renderedVal).not.toMatch(/(?<!\\)\$\(/);
      if (renderedVal !== "Bearer $GATEWAY_API_KEY") {
        expect(renderedVal, line).not.toMatch(/(?<!\\)\$/);
      }
    }
  }
});

test("property: decodeRequest messagesCompat rejects every known request parameter and prototype key as envelope_field", () => {
  const knownFields = [
    "model",
    "messages",
    "system",
    "tools",
    "tool_choice",
    "max_tokens",
    "temperature",
    "top_p",
    "top_k",
    "thinking",
    "metadata",
    "output_config",
    "stream",
    "__proto__",
    "constructor",
    "prototype",
  ];
  for (const field of knownFields) {
    if (!["__proto__", "constructor", "prototype"].includes(field)) {
      expect(isKnownRequestParameter(field), field).toBe(true);
    }
    const payload: Record<string, unknown> = {
      model: "m1",
      messages: [{ role: "user", content: "hi" }],
      max_tokens: 16,
      metadata: { reasoning_effort: "high" },
    };
    const decoded = decodeRequest(payload, "messages", {
      mode: "compat",
      messagesCompat: {
        envelope_field: field,
        effort_values: ["high"],
        prefix_reasoning_history: true,
      },
    });
    expect(decoded.reasoningEffort, field).toBeUndefined();
    expect(decoded.prefixReasoningHistory, field).toBeUndefined();
  }
});

test("property: providerValidationSample returns a non-empty operation-appropriate payload for every non-multipart non-batch operation", () => {
  const expectedKey: Partial<Record<(typeof operations)[number], string>> = {
    chat: "messages",
    messages: "messages",
    responses: "input",
    gemini: "contents",
    completions: "prompt",
    embeddings: "input",
    moderations: "input",
    rerank: "query",
    images: "prompt",
    image_edits: "prompt",
    videos: "prompt",
    speech: "input",
    music: "prompt",
  };
  for (const op of operations) {
    const sample = providerValidationSample(op);
    expect(typeof sample).toBe("object");
    expect(sample).not.toBeNull();
    const key = expectedKey[op];
    if (key) expect(sample[key], op).toBeDefined();
  }
});
