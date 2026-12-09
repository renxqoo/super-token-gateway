import { expect, test } from "bun:test";
import { compileProviderBinding } from "../binding.ts";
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

const provider: DeclarativeProvider = {
  name: "openai-like",
  version: "1.0.0",
  source: "builtin",
  plugin_id: null,
  kind: "DECLARATIVE",
  deepSeekMessages: false,
  config: {
    base_dialect: "openai_chat",
    usage_dialect: "openai",
    stream_framing: "sse",
    auth: { scheme: "bearer" },
    endpoints: { chat: { path: "/v1/chat/completions" } },
    include_stream_usage_option: true,
  },
};

const signer: RequestSigner = {
  staticHeader: () => ({ name: "authorization", value: "Bearer sk-live", valid: true }),
  sign: async () => {},
};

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
