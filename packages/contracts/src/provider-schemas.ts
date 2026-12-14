import { z } from "zod";
import {
  operations,
  pricingAttributeKeys,
  protocols,
  providerHealthScopes,
  providerRetryKinds,
  streamFramings,
  usageAliasTargets,
  usageDialects,
  wasmProviderHooks,
  wireDialects,
} from "@gateway/ai/values";
import {
  assertSafeEndpointTemplate,
  assertSafeRelativePath,
  isChatReasoningField,
  isProviderRuleHeader,
  type AuthSchemeConfig,
  type DeclarativeProviderConfig,
  type EndpointTemplate,
  type ErrorMatchRule,
  type ProviderAdapterOverrides,
  type ResponseTransformRule,
  type UsageAliasRule,
  type WasmProviderConfig,
} from "@gateway/ai";
import { requestPolicySchema } from "./public.ts";
import { modelProfileSchema, modelProfilesSchema } from "./provider-profile-schemas.ts";
import {
  binaryResponseSchema,
  bodyTransformRuleSchema,
  headerNameSchema,
  headerValueSchema,
  messagesCompatSchema,
  providerErrorDiagnosticsSchema,
  requestRuleSchema,
  safeFieldPathSchema,
} from "./provider-rule-schemas.ts";
import type { ExactDiscriminatedUnionSchemaFor, ExactSchemaFor } from "./schema-parity.ts";

type ChannelAdapterOverridesContract = ProviderAdapterOverrides & {
  reconciliation_evidence_required?: boolean | undefined;
  reconciliation_response_id_path?: string | undefined;
  reconciliation_response_id_header?: string | undefined;
};

export const providerNameSchema = z.string().regex(/^[a-z0-9][a-z0-9_-]{1,63}$/);

const endpointPathSchema = (allowed?: ReadonlySet<string>, maxLength = 512) =>
  z
    .string()
    .min(1)
    .max(maxLength)
    .superRefine((val, ctx) => {
      try {
        assertSafeEndpointTemplate(val, allowed);
      } catch (err) {
        ctx.addIssue({
          code: "custom",
          message: err instanceof Error ? err.message : "Invalid endpoint path template",
        });
      }
    });

const safeEndpointPathSchema = endpointPathSchema();
const streamEndpointPathSchema = endpointPathSchema(undefined, 667);
const asyncTaskQueryPathSchema = endpointPathSchema(new Set(["task_id"])).refine(
  (path) => !path.includes("#"),
  "Task query paths cannot contain fragments",
);

function readRepeatingQuantifier(
  pattern: string,
  pos: number,
): { end: number; repeating: boolean; variable: boolean; unbounded: boolean } | null {
  const ch = pattern[pos];
  if (ch === "*" || ch === "+") {
    const end = pattern[pos + 1] === "?" ? pos + 2 : pos + 1;
    return { end, repeating: true, variable: true, unbounded: true };
  }
  if (ch === "?") {
    const end = pattern[pos + 1] === "?" ? pos + 2 : pos + 1;
    return { end, repeating: false, variable: true, unbounded: false };
  }
  if (ch === "{") {
    const match = /^\{(\d+)(?:,(\d*))?\}/.exec(pattern.slice(pos));
    if (!match) return null;
    const min = Number(match[1]);
    const hasComma = match[0].includes(",");
    const max = hasComma ? (match[2] === "" ? Infinity : Number(match[2])) : min;
    const next = pos + match[0].length;
    const end = pattern[next] === "?" ? next + 1 : next;
    return { end, repeating: max > 1, variable: min !== max, unbounded: max === Infinity };
  }
  return null;
}

function isSafeRegexPattern(pattern: string): boolean {
  const stack: { hasQuantifier: boolean; hasAlternation: boolean }[] = [
    { hasQuantifier: false, hasAlternation: false },
  ];
  let inClass = false;
  let unboundedCount = 0;
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]!;
    if (ch === "\\") {
      const next = pattern[i + 1];
      if (!inClass && next !== undefined && ((next >= "1" && next <= "9") || next === "k")) {
        return false;
      }
      i++;
      continue;
    }
    if (inClass) {
      if (ch === "]") inClass = false;
      continue;
    }
    if (ch === "[") {
      inClass = true;
      continue;
    }
    if (ch === "(") {
      stack.push({ hasQuantifier: false, hasAlternation: false });
      if (pattern[i + 1] === "?") {
        const prefix = pattern.slice(i + 2);
        if (prefix.startsWith("<=") || prefix.startsWith("<!")) {
          i += 3;
        } else if (prefix.startsWith("<")) {
          const close = pattern.indexOf(">", i + 3);
          if (close === -1) return false;
          i = close;
        } else if (prefix.startsWith(":") || prefix.startsWith("=") || prefix.startsWith("!")) {
          i += 2;
        }
      }
      continue;
    }
    if (ch === "|") {
      stack[stack.length - 1]!.hasAlternation = true;
      continue;
    }
    if (ch === ")") {
      if (stack.length === 1) return false;
      const closed = stack.pop()!;
      const parent = stack[stack.length - 1]!;
      const quant = readRepeatingQuantifier(pattern, i + 1);
      if (quant?.unbounded && ++unboundedCount > 2) return false;
      if (quant?.repeating) {
        if (closed.hasQuantifier || closed.hasAlternation) return false;
        parent.hasQuantifier = true;
        i = quant.end - 1;
      } else {
        if (closed.hasQuantifier || quant?.variable) parent.hasQuantifier = true;
        if (closed.hasAlternation) parent.hasAlternation = true;
        if (quant) i = quant.end - 1;
      }
      continue;
    }
    const quant = readRepeatingQuantifier(pattern, i);
    if (quant) {
      if (quant.unbounded && ++unboundedCount > 2) return false;
      if (quant.repeating || quant.variable) stack[stack.length - 1]!.hasQuantifier = true;
      i = quant.end - 1;
    }
  }
  return !inClass && stack.length === 1;
}

const safeRegexSchema = z
  .string()
  .min(1)
  .max(128)
  .superRefine((val, ctx) => {
    if (!isSafeRegexPattern(val)) {
      ctx.addIssue({
        code: "custom",
        message: "Nested quantifiers, quantified alternations, and backreferences are not allowed",
      });
      return;
    }
    try {
      new RegExp(val);
    } catch {
      ctx.addIssue({ code: "custom", message: "Invalid regular expression" });
    }
  });

const rawAuthSchemeSchema = z.discriminatedUnion("scheme", [
  z.object({ scheme: z.literal("none") }).strict(),
  z.object({ scheme: z.literal("bearer") }).strict(),
  z
    .object({
      scheme: z.literal("header"),
      header_name: headerNameSchema,
      prefix: headerValueSchema.optional(),
    })
    .strict(),
  z
    .object({
      scheme: z.literal("query"),
      param_name: z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/),
    })
    .strict(),
  z
    .object({
      scheme: z.literal("azure_key"),
      default_api_version: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}(?:-preview)?$/)
        .optional(),
    })
    .strict(),
  z
    .object({
      scheme: z.literal("aws_sigv4"),
      service: z.string().regex(/^[a-z0-9-]{1,64}$/),
    })
    .strict(),
  z.object({ scheme: z.literal("gcp_vertex_oauth") }).strict(),
  z
    .object({
      scheme: z.literal("hmac_sha256"),
      signature_header: headerNameSchema,
      timestamp_header: headerNameSchema,
      key_id_header: headerNameSchema.optional(),
      signature_prefix: headerValueSchema.optional(),
      encoding: z.enum(["hex", "base64"]).optional(),
    })
    .strict(),
]);

const authSchemeSchema = rawAuthSchemeSchema satisfies ExactDiscriminatedUnionSchemaFor<
  AuthSchemeConfig,
  z.output<typeof rawAuthSchemeSchema>,
  "scheme"
>;

const rawModelListProbeSchema = z
  .object({
    path: z
      .string()
      .min(1)
      .max(256)
      .superRefine((val, ctx) => {
        if (/[#\\]/.test(val)) {
          ctx.addIssue({
            code: "custom",
            message: "Model list probe path must not contain a fragment or backslash",
          });
          return;
        }
        try {
          assertSafeRelativePath(val);
        } catch (err) {
          ctx.addIssue({
            code: "custom",
            message: err instanceof Error ? err.message : "Invalid probe path",
          });
        }
      }),
    origin_relative: z.boolean().optional(),
    auth: authSchemeSchema.optional(),
  })
  .strict();

const modelListProbeSchema = rawModelListProbeSchema satisfies ExactSchemaFor<
  NonNullable<DeclarativeProviderConfig["model_list_probe"]>,
  z.output<typeof rawModelListProbeSchema>
>;

const rawTokenCountEntrySchema = z
  .object({
    path: endpointPathSchema(new Set(["encoded_model"])).refine(
      (path) => !/[?#\\]/.test(path),
      "Token count path must not contain a query, fragment or backslash",
    ),
    input_tokens_path: safeFieldPathSchema,
    timeout_ms: z.int().min(10).max(1000).optional(),
    request_transforms: z.array(bodyTransformRuleSchema).max(32).optional(),
  })
  .strict();

const tokenCountEntrySchema = rawTokenCountEntrySchema satisfies ExactSchemaFor<
  NonNullable<NonNullable<DeclarativeProviderConfig["token_count"]>["chat"]>,
  z.output<typeof rawTokenCountEntrySchema>
>;

const tokenCountSchema = z.partialRecord(z.enum(protocols), tokenCountEntrySchema.nullable());

const rawResponseTransformRuleSchema = z.discriminatedUnion("op", [
  z
    .object({
      op: z.literal("rename"),
      from: safeFieldPathSchema,
      to: safeFieldPathSchema,
      overwrite: z.boolean().optional(),
    })
    .strict(),
  z.object({ op: z.literal("drop"), path: safeFieldPathSchema }).strict(),
  z
    .object({ op: z.literal("set_default"), path: safeFieldPathSchema, value: z.unknown() })
    .strict(),
]);

const responseTransformRuleSchema =
  rawResponseTransformRuleSchema satisfies ExactDiscriminatedUnionSchemaFor<
    ResponseTransformRule,
    z.output<typeof rawResponseTransformRuleSchema>,
    "op"
  >;

const rawErrorMatchRuleSchema = z
  .object({
    when_http_status: z.array(z.number().int().min(100).max(599)).min(1).max(20).optional(),
    path: safeFieldPathSchema,
    equals: z.union([z.string(), z.number(), z.boolean()]).optional(),
    not_equals: z.union([z.string(), z.number(), z.boolean()]).optional(),
    in: z
      .array(z.union([z.string(), z.number()]))
      .min(1)
      .max(64)
      .optional(),
    regex: safeRegexSchema.optional(),
    retry_kind: z.enum(providerRetryKinds),
    health_scope: z.enum(providerHealthScopes).optional(),
    execution: z.literal("NOT_EXECUTED").optional(),
    http_status: z.number().int().min(400).max(599).optional(),
    message_path: safeFieldPathSchema.optional(),
    retry_after_path: safeFieldPathSchema.optional(),
  })
  .strict()
  .refine(
    (r) =>
      r.execution === undefined ||
      (r.regex === undefined &&
        r.not_equals === undefined &&
        (r.equals !== undefined || r.in !== undefined)),
    { message: "An execution assertion requires exact provider error code matching" },
  )
  .refine(
    (r) =>
      r.equals !== undefined ||
      r.not_equals !== undefined ||
      r.in !== undefined ||
      r.regex !== undefined,
    {
      message: "error_rules entry must specify equals, not_equals, in, or regex",
    },
  );

const errorMatchRuleSchema = rawErrorMatchRuleSchema satisfies ExactSchemaFor<
  ErrorMatchRule,
  z.output<typeof rawErrorMatchRuleSchema>
>;

const rawUsageAliasRuleSchema = z
  .object({
    target: z.enum(usageAliasTargets),
    source_path: safeFieldPathSchema,
  })
  .strict();

const usageAliasRuleSchema = rawUsageAliasRuleSchema satisfies ExactSchemaFor<
  UsageAliasRule,
  z.output<typeof rawUsageAliasRuleSchema>
>;

type UsageCachePartitionContract = NonNullable<DeclarativeProviderConfig["usage_cache_partition"]>;

const rawUsageCacheWritesSchema = z
  .object({
    total_fields: z.array(safeFieldPathSchema).min(1).max(4),
    ttl_5m_field: safeFieldPathSchema.optional(),
    ttl_1h_field: safeFieldPathSchema.optional(),
  })
  .strict();

const usageCacheWritesSchema = rawUsageCacheWritesSchema satisfies ExactSchemaFor<
  NonNullable<UsageCachePartitionContract["writes"]>,
  z.output<typeof rawUsageCacheWritesSchema>
>;

const rawUsageCachePartitionSchema = z
  .object({
    hit_field: safeFieldPathSchema,
    miss_field: safeFieldPathSchema.optional(),
    writes: usageCacheWritesSchema.optional(),
  })
  .strict()
  .refine(({ hit_field, miss_field, writes }) => {
    const fields = [
      hit_field,
      miss_field,
      ...(writes?.total_fields ?? []),
      writes?.ttl_5m_field,
      writes?.ttl_1h_field,
    ].filter((field) => field !== undefined);
    return new Set(fields).size === fields.length;
  });

const usageCachePartitionSchema = rawUsageCachePartitionSchema satisfies ExactSchemaFor<
  UsageCachePartitionContract,
  z.output<typeof rawUsageCachePartitionSchema>
>;

const pricingAttributePathsSchema = z.partialRecord(
  z.enum(pricingAttributeKeys),
  safeFieldPathSchema,
);

const textInputControlsSchema = z
  .record(
    z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/),
    z.union([
      z.enum(["boolean", "nonnegative_integer"]),
      z
        .array(
          z.union([
            z.null(),
            z
              .record(
                z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/),
                z.union([z.string().max(128), z.boolean(), z.null()]),
              )
              .refine(
                (fields) => Object.keys(fields).length >= 1 && Object.keys(fields).length <= 8,
              )
              .meta({ minProperties: 1, maxProperties: 8 }),
          ]),
        )
        .min(1)
        .max(8),
    ]),
  )
  .refine((controls) => Object.keys(controls).length <= 16)
  .meta({ maxProperties: 16 });

const rawEndpointTemplateSchema = z
  .object({
    path: safeEndpointPathSchema,
    protocol: z.enum(protocols).optional(),
    stream_path: streamEndpointPathSchema.optional(),
    stream_protocol: z.enum(protocols).optional(),
    query: z.record(z.string().min(1).max(64), z.string().max(256)).optional(),
    stream_query: z.record(z.string().min(1).max(64), z.string().max(256)).optional(),
  })
  .strict();

const endpointTemplateSchema = rawEndpointTemplateSchema satisfies ExactSchemaFor<
  EndpointTemplate,
  z.output<typeof rawEndpointTemplateSchema>
>;

const mediaEventNameSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[^\r\n\0]+$/);
const rawMediaStreamImageSchema = z
  .object({ event: mediaEventNameSchema, data_path: safeFieldPathSchema.optional() })
  .strict();
const mediaStreamImageSchema = rawMediaStreamImageSchema satisfies ExactSchemaFor<
  NonNullable<DeclarativeProviderConfig["media_stream_image"]>,
  z.output<typeof rawMediaStreamImageSchema>
>;
type MediaStreamTerminalContract = NonNullable<DeclarativeProviderConfig["media_stream_terminal"]>;
const rawMediaStreamTerminalEventSchema = z.object({ event: mediaEventNameSchema }).strict();
const rawMediaStreamTerminalPathSchema = z
  .object({
    path: safeFieldPathSchema,
    equals: z.union([z.string().max(128), z.number().int(), z.boolean()]),
  })
  .strict();
const mediaStreamTerminalSchema = z.union([
  rawMediaStreamTerminalEventSchema satisfies ExactSchemaFor<
    Extract<MediaStreamTerminalContract, { event: string }>,
    z.output<typeof rawMediaStreamTerminalEventSchema>
  >,
  rawMediaStreamTerminalPathSchema satisfies ExactSchemaFor<
    Extract<MediaStreamTerminalContract, { path: string }>,
    z.output<typeof rawMediaStreamTerminalPathSchema>
  >,
]);

const wireDialectSchema = z.enum(wireDialects);
const usageDialectSchema = z.enum(usageDialects);
const streamFramingSchema = z.enum(streamFramings);

const rawPathOverrideObjectSchema = z
  .object({
    path: safeEndpointPathSchema,
    stream_path: streamEndpointPathSchema.optional(),
  })
  .strict();

const pathOverrideObjectSchema = rawPathOverrideObjectSchema satisfies ExactSchemaFor<
  Extract<NonNullable<ProviderAdapterOverrides["path_override"]>, object>,
  z.output<typeof rawPathOverrideObjectSchema>
>;

const rawUpstreamProtocolObjectSchema = z
  .object({
    protocol: z.enum(protocols),
    declarative_base_dialects: z.array(wireDialectSchema).min(1).max(wireDialects.length),
  })
  .strict();

const upstreamProtocolObjectSchema = rawUpstreamProtocolObjectSchema satisfies ExactSchemaFor<
  Extract<NonNullable<ProviderAdapterOverrides["upstream_protocol"]>, object>,
  z.output<typeof rawUpstreamProtocolObjectSchema>
>;

const rawAdapterOverridesSchema = z
  .object({
    extra_headers: z.record(headerNameSchema, headerValueSchema).optional(),
    query_params: z.record(z.string().min(1).max(64), z.string().max(256)).optional(),
    path_override: z.union([safeEndpointPathSchema, pathOverrideObjectSchema]).optional(),
    upstream_protocol: z.union([z.enum(protocols), upstreamProtocolObjectSchema]).optional(),
    request_transforms: z.array(bodyTransformRuleSchema).max(64).optional(),
    request_rules: z.array(requestRuleSchema).max(32).optional(),
    token_count: tokenCountSchema.optional(),
    text_input_controls: textInputControlsSchema.optional(),
    pricing_attribute_paths: pricingAttributePathsSchema.optional(),
    model_profile: modelProfileSchema.optional(),
    response_transforms: z.array(responseTransformRuleSchema).max(64).optional(),
    error_rules: z.array(errorMatchRuleSchema).max(64).optional(),
    error_diagnostics: providerErrorDiagnosticsSchema.optional(),
    usage_aliases: z.array(usageAliasRuleSchema).max(32).optional(),
    usage_cache_partition: usageCachePartitionSchema.optional(),
    media_stream_terminal: mediaStreamTerminalSchema.optional(),
    media_stream_image: mediaStreamImageSchema.optional(),
    backfill_missing_reasoning_on_tool_turns: z.boolean().optional(),
    strip_custom_tool_type: z.boolean().optional(),
    messages_compat: messagesCompatSchema.optional(),
    binary_response: binaryResponseSchema.optional(),
    model_list_probe: modelListProbeSchema.optional(),
    reconciliation_evidence_required: z.boolean().optional(),
    reconciliation_response_id_path: safeFieldPathSchema.optional(),
    reconciliation_response_id_header: z
      .string()
      .max(64)
      .regex(/^(?:[A-Za-z0-9-]*-)?(?:request-id|requestid|correlation-id|trace-id)$/i)
      .optional(),
  })
  .strict();

const adapterOverridesSchema = rawAdapterOverridesSchema satisfies ExactSchemaFor<
  ChannelAdapterOverridesContract,
  z.output<typeof rawAdapterOverridesSchema>
>;

export const channelAdapterConfigSchema = adapterOverridesSchema;

export const routeAdapterOverridesSchema = adapterOverridesSchema
  .omit({ model_list_probe: true })
  .extend({
    tokenizer: z
      .object({
        plugin_id: z.uuid(),
        mode: z.enum(["shadow", "billing"]).default("shadow"),
      })
      .strict()
      .optional(),
  });

const rawAsyncTaskProviderConfigSchema = z
  .object({
    query_path: asyncTaskQueryPathSchema,
    query_param: z
      .string()
      .regex(/^[A-Za-z0-9_.-]{1,64}$/)
      .optional(),
    task_id_path: safeFieldPathSchema.optional(),
    status_path: safeFieldPathSchema.optional(),
    succeeded_values: z.array(z.string().min(1).max(64)).min(1).max(32).optional(),
    failed_values: z.array(z.string().min(1).max(64)).min(1).max(32).optional(),
    error_code_path: safeFieldPathSchema.optional(),
    error_message_path: safeFieldPathSchema.optional(),
    refundable_system_error_codes: z
      .array(z.union([z.string(), z.int()]))
      .max(64)
      .optional(),
    non_refundable_error_codes: z
      .array(z.union([z.string(), z.int()]))
      .max(64)
      .optional(),
    billed_indicator_path: safeFieldPathSchema.optional(),
  })
  .strict();

const asyncTaskProviderConfigSchema = rawAsyncTaskProviderConfigSchema satisfies ExactSchemaFor<
  NonNullable<DeclarativeProviderConfig["async_task_config"]>,
  z.output<typeof rawAsyncTaskProviderConfigSchema>
>;

const endpointKeySet = new Set<string>([...operations, "default"]);

const rawDeclarativeProviderConfigSchema = z
  .object({
    base_dialect: wireDialectSchema,
    usage_dialect: usageDialectSchema,
    stream_framing: streamFramingSchema.optional(),
    auth: authSchemeSchema,
    endpoints: z
      .record(z.string(), endpointTemplateSchema)
      .refine((rec) => Object.keys(rec).length > 0, {
        message: "endpoints must define at least one operation or default",
      })
      .refine((rec) => Object.keys(rec).every((k) => endpointKeySet.has(k)), {
        message: "endpoints contains unsupported operation key",
      }),
    extra_headers: z.record(headerNameSchema, headerValueSchema).optional(),
    model_field: safeFieldPathSchema.nullable().optional(),
    stream_field: safeFieldPathSchema.nullable().optional(),
    include_stream_usage_option: z.boolean().optional(),
    request_transforms: z.array(bodyTransformRuleSchema).max(64).optional(),
    request_rules: z.array(requestRuleSchema).max(32).optional(),
    token_count: tokenCountSchema.optional(),
    text_input_controls: textInputControlsSchema.optional(),
    pricing_attribute_paths: pricingAttributePathsSchema.optional(),
    model_profiles: modelProfilesSchema.optional(),
    response_transforms: z.array(responseTransformRuleSchema).max(64).optional(),
    error_rules: z.array(errorMatchRuleSchema).max(64).optional(),
    error_diagnostics: providerErrorDiagnosticsSchema.optional(),
    usage_aliases: z.array(usageAliasRuleSchema).max(32).optional(),
    usage_cache_partition: usageCachePartitionSchema.optional(),
    media_stream_terminal: mediaStreamTerminalSchema.optional(),
    media_stream_image: mediaStreamImageSchema.optional(),
    reasoning_field: safeFieldPathSchema
      .refine(
        (field) => field.includes(".") || isChatReasoningField(field),
        "Reasoning field conflicts with a Chat message field",
      )
      .optional(),
    backfill_missing_reasoning_on_tool_turns: z.boolean().optional(),
    strip_custom_tool_type: z.boolean().optional(),
    messages_compat: messagesCompatSchema.optional(),
    binary_response: binaryResponseSchema.optional(),
    model_list_probe: modelListProbeSchema.optional(),
    async_task_config: asyncTaskProviderConfigSchema.optional(),
  })
  .strict();

export const declarativeProviderConfigSchema =
  rawDeclarativeProviderConfigSchema satisfies ExactSchemaFor<
    DeclarativeProviderConfig,
    z.output<typeof rawDeclarativeProviderConfigSchema>
  >;

export const completeDeclarativeProviderConfigSchema = declarativeProviderConfigSchema
  .refine(
    ({ auth, request_rules }) =>
      !request_rules?.some((rule) =>
        Object.keys(rule.headers ?? {}).some((header) => !isProviderRuleHeader(header, auth)),
      ),
    "Conditional request rules cannot change the provider authentication headers",
  )
  .refine(
    ({ messages_compat, reasoning_field }) =>
      !messages_compat || isChatReasoningField(reasoning_field),
    {
      path: ["messages_compat"],
      message: "messages_compat requires a single-segment reasoning_field",
    },
  );

const rawWasmProviderConfigSchema = z
  .object({
    base_dialect: wireDialectSchema,
    usage_dialect: usageDialectSchema,
    stream_framing: streamFramingSchema.optional(),
    auth: authSchemeSchema,
    extra_headers: z.record(headerNameSchema, headerValueSchema).optional(),
    error_diagnostics: providerErrorDiagnosticsSchema.optional(),
    request_input: z.literal("client").optional(),
    model_profiles: modelProfilesSchema.optional(),
    async_task_config: asyncTaskProviderConfigSchema.optional(),
    hooks: z
      .array(z.enum(wasmProviderHooks))
      .min(1)
      .max(wasmProviderHooks.length)
      .refine((hooks) => hooks.includes("adapt_request"), {
        message: "WASM provider hooks must include adapt_request",
      }),
    grants: z.array(z.literal("extract_usage")).max(4).optional(),
    fuel_budget: z.number().int().min(10_000).max(50_000_000).optional(),
    max_memory_bytes: z
      .number()
      .int()
      .min(65_536)
      .max(64 * 1024 * 1024)
      .optional(),
    failure_policy: z.literal("FAIL_CLOSED").optional(),
  })
  .strict()
  .refine((config) => config.request_input !== "client" || config.base_dialect !== "passthrough", {
    path: ["request_input"],
    message: "A client request input requires a declared upstream dialect",
  })
  .refine(
    (config) =>
      (config.request_input !== "client" && config.base_dialect !== "passthrough") ||
      Object.values(config.model_profiles ?? {}).every((profile) =>
        Object.values(profile.request_aliases ?? {}).every((rules) => !rules.length),
      ),
    {
      path: ["model_profiles"],
      message: "Provider request aliases require shared request conversion",
    },
  );

export const wasmProviderConfigSchema = rawWasmProviderConfigSchema satisfies ExactSchemaFor<
  WasmProviderConfig,
  z.output<typeof rawWasmProviderConfigSchema>
>;

export const previewProviderSchema = z
  .object({
    provider: providerNameSchema.optional(),
    adapter_version_id: z.uuid().optional(),
    base_url: z.url().max(1000),
    operation: z.enum(operations).default("chat"),
    upstream_model: z.string().min(1).max(200),
    stream: z.boolean().default(false),
    client_body: z.record(z.string(), z.unknown()).optional(),
    probe_sample: z
      .literal(true)
      .describe("Generate a probe request instead of supplying client_body")
      .optional(),
    channel_adapter_config: channelAdapterConfigSchema.optional(),
    adapter_overrides: routeAdapterOverridesSchema.optional(),
    output_bound: z.number().int().positive().optional(),
    request_policy: requestPolicySchema.optional(),
    mock_upstream_response: z
      .object({
        status: z.number().int().min(100).max(599).default(200),
        headers: z.record(z.string(), z.string()).optional(),
        body: z.record(z.string(), z.unknown()),
      })
      .strict()
      .optional(),
  })
  .strict()
  .refine(
    ({ provider, adapter_version_id }) =>
      (provider !== undefined) !== (adapter_version_id !== undefined),
    {
      message: "Choose an adapter version or a built-in preview preset",
    },
  )
  .refine((body) => (body.client_body !== undefined) !== (body.probe_sample === true), {
    message: "Supply either client_body or probe_sample",
  })
  .meta({ oneOf: [{ required: ["client_body"] }, { required: ["probe_sample"] }] });
