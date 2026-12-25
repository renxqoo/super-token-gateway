import { expect, test } from "bun:test";
import { bindingMinOutputTokens, compileProviderBinding } from "../binding.ts";
import { filterAnthropicBetaHeader } from "../provider/guards.ts";
import { planDeclarativeRequest } from "../plan.ts";
import { previewProviderRequest } from "../preview.ts";
import { planChannelProbe } from "../probe.ts";
import { parseClientJson, stringifyExact } from "../protocol/json.ts";
import type { ProviderAdapterOverrides } from "../provider/config.ts";
import type { DeclarativeProvider } from "../provider/resolved.ts";
import type { RequestSigner } from "../signer.ts";

const baseUrl = "https://api.openai.example";
const upstreamModel = "gpt-4o-2026";
const clientBody = { model: "gpt-4o", messages: [{ role: "user", content: "hi" }] };

test.each([false, true])(
  "Chat to Responses previews messageId and new client extensions (stream=%s)",
  async (stream) => {
    const request = await previewProviderRequest({
      resolved: {
        ...provider,
        config: {
          ...provider.config,
          base_dialect: "openai_responses",
          endpoints: { chat: { path: "/v1/responses" } },
        },
      },
      baseUrl,
      operation: "chat",
      upstreamModel,
      stream,
      clientBody: {
        messages: [
          {
            role: "user",
            content: "Read the balance",
            messageId: "msg-1",
            stepSeq: 0,
          },
          {
            role: "assistant",
            content: null,
            messageId: "msg-2",
            tool_calls: [
              { id: "call_1", type: "function", function: { name: "balance", arguments: "{}" } },
            ],
          },
          { role: "tool", content: "42", tool_call_id: "call_1", stepSeq: 2 },
        ],
      },
      requestPolicy: { conversion_mode: "compat" },
    });
    expect(request.parameter_compatibility?.dropped_fields).toEqual([
      "message.messageId",
      "message.stepSeq",
    ]);
    expect(request.prepared_request.body?.input).toEqual([
      {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: "Read the balance" }],
      },
      { type: "function_call", call_id: "call_1", name: "balance", arguments: "{}" },
      { type: "function_call_output", call_id: "call_1", output: "42" },
    ]);
  },
);

const provider: DeclarativeProvider = {
  name: "openai-like",
  version: "1.0.0",
  source: "builtin",
  plugin_id: null,
  kind: "DECLARATIVE",
  config: {
    base_dialect: "openai_chat",
    usage_dialect: "openai",
    stream_framing: "sse",
    auth: { scheme: "bearer" },
    endpoints: { chat: { path: "/v1/chat/completions" } },
    include_stream_usage_option: true,
  },
};

test("Chat native provider preview forwards message extensions in compat", async () => {
  const messages = [
    { role: "user", content: "hi", stepSeq: 3, clientNotes: { label: "draft" } },
    { role: "assistant", content: "Hello", model: "historical-model" },
  ];
  const request = await previewProviderRequest({
    resolved: provider,
    baseUrl,
    operation: "chat",
    upstreamModel,
    stream: false,
    clientBody: { messages },
    requestPolicy: { conversion_mode: "compat" },
  });
  expect(request.prepared_request.body?.messages).toEqual(messages);
  expect(request.parameter_compatibility?.dropped_fields).toEqual([]);
});

const signer: RequestSigner = {
  staticHeader: () => ({ name: "authorization", value: "Bearer sk-live", valid: true }),
  sign: async () => {},
};

test("reservation minimum follows the final output field after conditional renames", () => {
  for (const operation of ["chat", "messages"] as const) {
    for (const stream of [false, true]) {
      for (const match of [true, false]) {
        const binding = compileProviderBinding(
          {
            ...provider,
            config: {
              ...provider.config,
              endpoints: { default: { path: "/v1/chat/completions" } },
            },
          },
          {
            baseUrl,
            upstreamModel,
            channelAdapterConfig: undefined,
            routeAdapterOverrides: {
              request_rules: [
                {
                  match: { operation, fields: { model: match ? upstreamModel : "other" } },
                  body_transforms: [
                    { op: "rename", from: "max_completion_tokens", to: "max_tokens" },
                  ],
                },
              ],
            },
            requestPolicy: {
              upstream: {
                chat: {
                  parameter_ranges: {
                    max_tokens: { minimum: 1024 },
                    max_completion_tokens: { minimum: 256 },
                  },
                },
              },
            },
          },
        );
        const body = { ...clientBody, stream };
        const floor = match ? 1024 : 256;
        const plan = (outputBound: number) =>
          planDeclarativeRequest({
            binding,
            signer,
            operation,
            isStream: stream,
            clientBody: body,
            outputBound,
          });
        const planned = plan(floor);
        expect(planned?.outputLimit).toBe(String(floor));
        expect(() => plan(floor - 1)).toThrow(
          expect.objectContaining({ code: "unsupported_capability" }),
        );
        expect(bindingMinOutputTokens(binding, operation, stream, body)).toBe(floor);
      }
    }
  }
});

test("property: request rules match the outbound model and parameters before signing", () => {
  for (const upstream of ["route-a", "route-b"]) {
    for (const mode of ["fast", "standard"]) {
      const binding = compileProviderBinding(provider, {
        baseUrl,
        upstreamModel: upstream,
        channelAdapterConfig: {
          extra_headers: { "x-option": "default" },
          request_rules: [
            {
              match: { operation: "chat", upstream_model: "route-a", fields: { mode: "fast" } },
              headers: { "X-Option": "fast" },
              body_transforms: [{ op: "force_set", path: "vendor_option", value: true }],
            },
          ],
        },
        routeAdapterOverrides: undefined,
        requestPolicy: undefined,
      });
      const request = planDeclarativeRequest({
        binding,
        signer,
        operation: "chat",
        clientBody: { ...clientBody, mode },
        isStream: false,
      })!;
      if ("authorize" in request) throw new Error("Expected static authorization");
      const matches = upstream === "route-a" && mode === "fast";
      expect(new Headers(request.headers).get("x-option")).toBe(matches ? "fast" : "default");
      expect(JSON.parse(String(request.body)).vendor_option).toBe(matches ? true : undefined);
    }
  }
});

test("property: conditional request rules cannot overwrite transport or custom auth headers", () => {
  for (const header of ["host", "Authorization", "Content-Length", "X-Supplier-Key"]) {
    expect(() =>
      compileProviderBinding(
        {
          ...provider,
          config: { ...provider.config, auth: { scheme: "header", header_name: "x-supplier-key" } },
        },
        {
          baseUrl,
          upstreamModel,
          channelAdapterConfig: {
            request_rules: [{ match: { operation: "chat" }, headers: { [header]: "override" } }],
          },
          routeAdapterOverrides: undefined,
          requestPolicy: undefined,
        },
      ),
    ).toThrow("Invalid conditional provider request header");
  }
});

test("property: conditional body edits are checked against metering authorization", () => {
  for (const value of [1, 2]) {
    const binding = compileProviderBinding(provider, {
      baseUrl,
      upstreamModel,
      channelAdapterConfig: {
        request_rules: [
          {
            match: { operation: "chat" },
            body_transforms: [{ op: "force_set", path: "n", value }],
          },
        ],
      },
      routeAdapterOverrides: undefined,
      requestPolicy: undefined,
    });
    const request = () =>
      planDeclarativeRequest({
        binding,
        signer,
        operation: "chat",
        clientBody,
        isStream: false,
        alreadyValidated: true,
      });
    if (value === 1) expect(JSON.parse(String(request()!.body)).n).toBe(1);
    else expect(request).toThrow("Only one generation candidate is supported");
  }
});

test("property: conditional rules preserve the configured model and streaming fields", () => {
  for (const [path, value] of [
    ["model", "another-model"],
    ["stream", true],
    ["engine", "another-model"],
    ["live", true],
  ] as const) {
    const binding = compileProviderBinding(
      path === "engine" || path === "live"
        ? {
            ...provider,
            config: { ...provider.config, model_field: "engine", stream_field: "live" },
          }
        : provider,
      {
        baseUrl,
        upstreamModel,
        routeAdapterOverrides: undefined,
        requestPolicy: undefined,
        channelAdapterConfig: {
          request_rules: [
            { match: { operation: "chat" }, body_transforms: [{ op: "force_set", path, value }] },
          ],
        },
      },
    );
    expect(() =>
      planDeclarativeRequest({
        binding,
        signer,
        operation: "chat",
        clientBody,
        isStream: false,
      }),
    ).toThrow("changed the model or stream binding");
  }
});

test("property: token count never uses another generation endpoint in the provider binding", () => {
  for (const path of ["/v1/responses", "/v1/chat-stream/", "/v1/%72esponses", "/v1/count"]) {
    const binding = compileProviderBinding(
      {
        ...provider,
        config: {
          ...provider.config,
          endpoints: {
            chat: { path: "/v1/chat/completions", stream_path: "/v1/chat-stream" },
            responses: { path: "/v1/responses" },
          },
          token_count: { chat: { path, input_tokens_path: "usage.input_tokens" } },
        },
      },
      {
        baseUrl,
        upstreamModel,
        channelAdapterConfig: undefined,
        routeAdapterOverrides: undefined,
        requestPolicy: undefined,
      },
    );
    const planned = planDeclarativeRequest({
      binding,
      signer,
      operation: "chat",
      clientBody,
      isStream: false,
    })!;
    expect(planned.tokenCount?.url.pathname).toBe(path === "/v1/count" ? path : undefined);
  }
});

test("symptom: a declared provider control masks hosted search when native counting is configured", () => {
  const binding = compileProviderBinding(provider, {
    baseUrl,
    upstreamModel,
    channelAdapterConfig: {
      text_input_controls: { web_search_options: [{ search_context_size: "low" }] },
      token_count: { chat: { path: "/v1/count", input_tokens_path: "total" } },
    },
    routeAdapterOverrides: undefined,
    requestPolicy: undefined,
  });
  const plan = (extra: Record<string, unknown>) =>
    planDeclarativeRequest({
      binding,
      signer,
      operation: "chat",
      clientBody: { ...clientBody, ...extra },
      isStream: false,
      estimateInputTokens: true,
      meteredValidation: { allowPricedHostedTools: true },
    });
  expect(plan({})?.inputMeasurement?.reservationBasis).toBe("wire");
  const search = plan({ web_search_options: { search_context_size: "low" } });
  if (typeof search?.body !== "string") throw new Error("Expected a JSON generation request");
  expect(search.tokenCount?.body).toEqual(search.body);
  expect(search?.inputMeasurement).toMatchObject({
    coverage: "hosted_tool",
    reservationBasis: "ceiling",
  });
});

test("filterAnthropicBetaHeader allows supported beta flags, deduplicates, merges provider defaults, and strips unknown or CRLF values", () => {
  expect(
    filterAnthropicBetaHeader(
      "prompt-caching-2024-07-31, unknown-flag-2099, extended-cache-ttl-2025-04-11, PROMPT-CACHING-2024-07-31",
      "interleaved-thinking-2025-05-14",
    ),
  ).toBe("interleaved-thinking-2025-05-14,prompt-caching-2024-07-31,extended-cache-ttl-2025-04-11");
  expect(filterAnthropicBetaHeader("unknown-flag-2099")).toBeUndefined();
  expect(filterAnthropicBetaHeader("prompt-caching-2024-07-31\r\nx-injected: 1")).toBeUndefined();
});

test("planDeclarativeRequest propagates static auth headers into tokenCount plans and filters anthropic-beta only for messages", () => {
  const messagesBinding = compileProviderBinding(
    {
      ...provider,
      config: {
        ...provider.config,
        base_dialect: "anthropic_messages",
        usage_dialect: "anthropic",
        auth: { scheme: "header", header_name: "x-api-key" },
        extra_headers: { "anthropic-version": "2023-06-01" },
        endpoints: { messages: { path: "/v1/messages" } },
        token_count: {
          messages: { path: "/v1/messages/count_tokens", input_tokens_path: "input_tokens" },
        },
      },
    },
    {
      baseUrl,
      upstreamModel,
      channelAdapterConfig: undefined,
      routeAdapterOverrides: undefined,
      requestPolicy: undefined,
    },
  );
  const headerSigner: RequestSigner = {
    staticHeader: (auth) => ({
      name: auth.scheme === "bearer" ? "authorization" : auth.header_name.toLowerCase(),
      value: auth.scheme === "bearer" ? "Bearer sk-live" : "sk-ant-live",
      valid: true,
    }),
    sign: async () => {},
  };
  const planned = planDeclarativeRequest({
    binding: messagesBinding,
    signer: headerSigner,
    operation: "messages",
    clientBody: {
      model: upstreamModel,
      max_tokens: 64,
      messages: [{ role: "user", content: "hello" }],
    },
    clientHeaders: {
      "anthropic-beta": "prompt-caching-2024-07-31, rogue-beta",
      "x-evil": "drop",
    },
    isStream: false,
  })!;
  expect(planned.tokenCount?.headers["x-api-key"]).toBe("sk-ant-live");
  expect(planned.tokenCount?.headers["anthropic-beta"]).toBe("prompt-caching-2024-07-31");
  expect(planned.tokenCount?.headers["x-evil"]).toBeUndefined();
});

test("property: typed provider controls avoid a full-ceiling quote without allowing undeclared inputs", () => {
  const controls = { vendor_thinking: "boolean", vendor_budget: "nonnegative_integer" } as const;
  function plan(adapterConfig: ProviderAdapterOverrides, extra: Record<string, unknown>) {
    return planDeclarativeRequest({
      binding: compileProviderBinding(provider, {
        baseUrl,
        upstreamModel,
        channelAdapterConfig: adapterConfig,
        routeAdapterOverrides: undefined,
        requestPolicy: undefined,
      }),
      signer,
      operation: "chat",
      clientBody: { ...clientBody, ...extra },
      isStream: false,
      estimateInputTokens: true,
    });
  }
  for (const vendor_thinking of [true, false]) {
    for (const vendor_budget of [0, 1, 1024]) {
      const fields = { vendor_thinking, vendor_budget };
      const planned = plan({ text_input_controls: controls }, fields);
      if (!planned || "authorize" in planned) throw new Error("Expected a static request plan");
      expect(JSON.parse(planned.body as string)).toMatchObject(fields);
      expect(planned.inputMeasurement).toMatchObject({
        wireBytes: Buffer.byteLength(planned.body as string),
        coverage: "complete",
        reservationBasis: "wire",
      });
      expect(planned.inputMeasurement?.wireTokens).toBeGreaterThanOrEqual(
        Buffer.byteLength(planned.body as string),
      );
      expect(plan({}, fields)?.inputMeasurement).toMatchObject({
        coverage: "unknown",
        reservationBasis: "ceiling",
      });
      expect(
        plan({ text_input_controls: controls }, { ...fields, other: 1 })?.inputMeasurement
          ?.wireTokens,
      ).toBeUndefined();
    }
  }
  for (const vendor_budget of [-1, 1.5, "1", { text: "hidden" }])
    expect(
      plan({ text_input_controls: controls }, { vendor_budget })?.inputMeasurement?.wireTokens,
    ).toBeUndefined();
});

function executionRequest(adapterConfig: ProviderAdapterOverrides, isStream: boolean) {
  const planned = planDeclarativeRequest({
    binding: compileProviderBinding(provider, {
      baseUrl,
      upstreamModel,
      channelAdapterConfig: adapterConfig,
      routeAdapterOverrides: {},
      requestPolicy: undefined,
    }),
    signer,
    operation: "chat",
    clientBody: isStream ? { ...clientBody, stream: true } : clientBody,
    isStream,
  });
  if (!planned || "authorize" in planned) throw new Error("Expected a bearer request plan");
  const { authorization, ...headers } = planned.headers as Record<string, string>;
  return {
    url: planned.url.toString(),
    headers,
    authorization,
    body: JSON.parse(planned.body as string),
  };
}

async function previewRequest(
  adapterConfig: ProviderAdapterOverrides,
  stream: boolean,
  body = clientBody,
) {
  const preview = await previewProviderRequest({
    resolved: provider,
    baseUrl,
    operation: "chat",
    upstreamModel,
    stream,
    clientBody: body,
    channelAdapterConfig: adapterConfig,
  });
  const { authorization, ...headers } = preview.prepared_request.headers;
  return { ...preview.prepared_request, headers, authorization };
}

test("symptom: preview shows a channel content-type header that execution never sends", async () => {
  const adapterConfig = { extra_headers: { "Content-Type": "text/plain", "X-Tenant": "blue" } };
  const preview = await previewRequest(adapterConfig, false);
  const sent = executionRequest(adapterConfig, false);
  expect(sent.headers["content-type"]).toBe("application/json");
  expect(preview.headers["content-type"]).toBe("application/json");
  expect(preview.headers["x-tenant"]).toBe("blue");
  expect(preview.headers).toEqual(sent.headers);
});

test.each(["X-Provider-Key", "x-provider-key"])(
  "symptom: preview duplicates a redacted credential when the header is named %s",
  async (headerName) => {
    const preview = await previewProviderRequest({
      resolved: {
        ...provider,
        config: { ...provider.config, auth: { scheme: "header", header_name: headerName } },
      },
      baseUrl,
      upstreamModel,
      clientBody,
      operation: "chat",
      stream: false,
      channelAdapterConfig: { extra_headers: { "x-provider-key": "placeholder" } },
    });
    expect(preview.prepared_request.headers["x-provider-key"]).toBe("<REDACTED>");
  },
);

test.each(["set_default", "force_set"])(
  "property: %s previews every input depth through the JSON limit even when the transform makes the outbound body deeper",
  async (op) => {
    const path = "a.b.c.d.e.f";
    for (let depth = 0; depth <= 60; depth++) {
      const nested = `${"[".repeat(depth)}17${"]".repeat(depth)}`;
      const { channel } = parseClientJson(
        `{"channel":{"request_transforms":[{"op":"${op}","path":"${path}","value":${nested}}]}}`,
      ) as { channel: ProviderAdapterOverrides };
      const preview = await previewRequest(channel, false).catch((cause: unknown) => {
        throw new Error(`Preview failed for ${op} with input depth ${depth}`, { cause });
      });
      const witness = `${op} with input depth ${depth}`;
      expect(preview.body, witness).toEqual(executionRequest(channel, false).body);
      expect(stringifyExact(preview.body), witness).toContain(`"f":${nested}`);
    }
  },
);

test.each(["0.123456789012345678901", "0.9999999999999999999"])(
  "preview keeps the precise numeric token %s from the client payload",
  async (literal) => {
    const body = parseClientJson(
      `${JSON.stringify(clientBody).slice(0, -1)},"vendor_ratio":${literal}}`,
    ) as typeof clientBody;
    const preview = await previewRequest({}, false, body);
    expect(stringifyExact(preview.body)).toContain(`"vendor_ratio":${literal}`);
  },
);

test.each([
  ["unary", false],
  ["streaming", true],
] as const)(
  "%s preview matches the planned execution request apart from redacted credentials",
  async (_label, stream) => {
    const adapterConfig = { extra_headers: { "X-Tenant": "blue" }, query_params: { region: "eu" } };
    const preview = await previewRequest(adapterConfig, stream);
    const sent = executionRequest(adapterConfig, stream);
    expect(new URL(preview.url).searchParams.get("region")).toBe("eu");
    expect(preview.url).toBe(sent.url);
    expect(preview.headers).toEqual(sent.headers);
    expect(preview.body).toEqual(sent.body);
    expect(preview.body.model).toBe(upstreamModel);
    expect(sent.authorization).toBe("Bearer sk-live");
    expect(preview.authorization).toBe("Bearer <REDACTED>");
  },
);

test.each([
  ["client_error", 400],
  ["rate_limit", 429],
] as const)(
  "symptom: preview of a matched %s rule reported the mock upstream status instead of %d",
  async (retry_kind, expected) => {
    const preview = await previewProviderRequest({
      resolved: provider,
      baseUrl,
      operation: "chat",
      upstreamModel,
      stream: false,
      clientBody,
      routeAdapterOverrides: {
        error_rules: [{ path: "vendor_code", equals: "rejected", retry_kind }],
      },
      mockUpstreamResponse: { status: 200, body: { vendor_code: "rejected" } },
    });
    expect(preview.decoded_response).toMatchObject({ status: expected, retry_kind });
  },
);

test.each([
  ["missing completion data", { id: "chat-1" }, {}, "invalid_upstream"],
  [
    "visible output at zero tokens",
    {
      choices: [{ message: { content: "answer" } }],
      usage: { prompt_tokens: 4, completion_tokens: 0 },
    },
    {},
    "usage_alias_conflict",
  ],
  [
    "contradictory usage aliases",
    {
      choices: [{ message: { content: "answer" } }],
      usage: { prompt_tokens: 4, total_tokens: 8 },
      vendor: { output: 5 },
    },
    { usage_aliases: [{ source_path: "vendor.output", target: "output_tokens" }] },
    "usage_alias_conflict",
  ],
] satisfies [string, Record<string, unknown>, ProviderAdapterOverrides, string][])(
  "symptom: preview accepts %s while Gateway rejects the unary response",
  async (_scenario, body, routeAdapterOverrides, code) => {
    await expect(
      previewProviderRequest({
        resolved: provider,
        baseUrl,
        operation: "chat",
        upstreamModel,
        stream: false,
        clientBody,
        routeAdapterOverrides,
        mockUpstreamResponse: { status: 200, body },
      }),
    ).rejects.toMatchObject({ code });
  },
);

test("symptom: native preview exposes the provider model ID", async () => {
  const preview = await previewProviderRequest({
    resolved: provider,
    baseUrl,
    operation: "chat",
    upstreamModel,
    stream: false,
    clientBody,
    mockUpstreamResponse: {
      status: 200,
      body: {
        model: upstreamModel,
        choices: [{ message: { content: "answer" } }],
        usage: { prompt_tokens: 4, completion_tokens: 1 },
      },
    },
  });
  expect(preview.decoded_response).toMatchObject({
    body: { model: "gpt-4o" },
    extracted_usage: { input_tokens: "4", output_tokens: "1" },
  });
});

test("symptom: preview prepares video creation for an adapter without task lookup", async () => {
  await expect(
    previewProviderRequest({
      resolved: {
        ...provider,
        config: { ...provider.config, endpoints: { videos: { path: "/v1/videos" } } },
      },
      baseUrl,
      operation: "videos",
      upstreamModel,
      stream: false,
      clientBody: { model: upstreamModel, prompt: "a still scene" },
    }),
  ).rejects.toMatchObject({ code: "unsupported_capability" });
});

test("symptom: a connectivity probe sends a transformed request that serving rejects", async () => {
  const channel = {
    base_url: baseUrl,
    adapter_config: { request_transforms: [{ op: "force_set", path: "n", value: 2 }] },
  } satisfies { base_url: string; adapter_config: ProviderAdapterOverrides };
  await expect(planChannelProbe(channel, provider, upstreamModel, "chat")).rejects.toMatchObject({
    code: "billing_ceiling",
  });
});

test.each([
  ["", "/v1/chat/completions"],
  ["/", "/v1/chat/completions"],
  ["/tenant", "/tenant/v1/chat/completions"],
  ["/tenant/proxy/", "/tenant/proxy/v1/chat/completions"],
  ["/proxy/v1", "/proxy/v1/chat/completions"],
  ["/proxy/v1/", "/proxy/v1/chat/completions"],
] as const)(
  "property: Chat keeps the deployment prefix %s and exactly one endpoint version",
  async (prefix, expectedPath) => {
    const planned = planDeclarativeRequest({
      binding: compileProviderBinding(provider, {
        baseUrl: baseUrl + prefix,
        upstreamModel,
        channelAdapterConfig: {},
        routeAdapterOverrides: {},
        requestPolicy: undefined,
      }),
      signer,
      operation: "chat",
      clientBody,
      isStream: false,
    });
    if (!planned || "authorize" in planned) throw new Error("Expected bearer request plan");
    const preview = await previewProviderRequest({
      resolved: provider,
      baseUrl: baseUrl + prefix,
      operation: "chat",
      upstreamModel,
      stream: false,
      clientBody,
    });
    expect(planned.url.toString()).toBe(baseUrl + expectedPath);
    expect(preview.prepared_request.url).toBe(baseUrl + expectedPath);
  },
);

test("property: Gemini count and generation paths share a single model resource prefix", async () => {
  for (const upstreamModel of ["gemini-2.5-flash", "models/gemini-2.5-flash"]) {
    for (const action of ["generateContent", "streamGenerateContent", "countTokens"]) {
      const path = "/v1beta/models/${encoded_model}:";
      const binding = compileProviderBinding(
        {
          ...provider,
          config: {
            base_dialect: "gemini",
            usage_dialect: "gemini",
            auth: { scheme: "none" },
            model_field: null,
            stream_field: null,
            endpoints: {
              default: {
                path: path + "generateContent",
                stream_path: path + "streamGenerateContent",
              },
            },
            token_count: { gemini: { path: path + action, input_tokens_path: "totalTokens" } },
          },
        },
        {
          baseUrl,
          upstreamModel,
          channelAdapterConfig: undefined,
          routeAdapterOverrides: undefined,
          requestPolicy: undefined,
        },
      );
      const plan = planDeclarativeRequest({
        binding,
        signer,
        operation: "gemini",
        clientBody: { contents: [{ role: "user", parts: [{ text: "Hi" }] }] },
        isStream: true,
      })!;
      const request =
        "authorize" in plan ? await plan.authorize(new AbortController().signal) : plan;
      expect(request.url.pathname).toBe("/v1beta/models/gemini-2.5-flash:streamGenerateContent");
      expect(plan.tokenCount?.url.pathname).toBe(
        action === "countTokens" ? "/v1beta/models/gemini-2.5-flash:countTokens" : undefined,
      );
    }
  }
});
