import { z } from "zod";
import { upstreamParameterPolicySchema } from "@gateway/contracts";
import { audioInputFormats, audioInputProtocols, operations, protocols } from "@gateway/ai/values";
import {
  assertSafeEndpointTemplate,
  assertSafeFieldPath,
  isProviderRuleHeader,
  validRequestParameterAlias,
} from "@gateway/ai";

export const providerNameSchema = z.string().regex(/^[a-z0-9][a-z0-9_-]{1,63}$/);

export const headerNameSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

export const headerValueSchema = z
  .string()
  .max(2048)
  .regex(/^[\t\x20-\x7e]*$/, "Header value must contain only printable ASCII characters");

const safeFieldPathSchema = z
  .string()
  .min(1)
  .max(128)
  .superRefine((val, ctx) => {
    try {
      assertSafeFieldPath(val);
    } catch (err) {
      ctx.addIssue({
        code: "custom",
        message: err instanceof Error ? err.message : "Invalid field path",
      });
    }
  });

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

const safeRegexSchema = z
  .string()
  .min(1)
  .max(128)
  .superRefine((val, ctx) => {
    if (/\([^)]*[+*][^)]*\)[+*?]/.test(val)) {
      ctx.addIssue({ code: "custom", message: "Nested quantifiers are not allowed in regex" });
      return;
    }
    try {
      new RegExp(val);
    } catch {
      ctx.addIssue({ code: "custom", message: "Invalid regular expression" });
    }
  });

const authSchemeSchema = z.discriminatedUnion("scheme", [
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

const bodyTransformRuleSchema = z.discriminatedUnion("op", [
  z
    .object({
      op: z.literal("rename"),
      from: safeFieldPathSchema,
      to: safeFieldPathSchema,
      overwrite: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal("move_to"),
      from: safeFieldPathSchema,
      to: safeFieldPathSchema,
      overwrite: z.boolean().optional(),
    })
    .strict(),
  z.object({ op: z.literal("drop"), path: safeFieldPathSchema }).strict(),
  z
    .object({ op: z.literal("set_default"), path: safeFieldPathSchema, value: z.unknown() })
    .strict(),
  z.object({ op: z.literal("force_set"), path: safeFieldPathSchema, value: z.unknown() }).strict(),
  z
    .object({
      op: z.literal("clamp"),
      path: safeFieldPathSchema,
      min: z.number().finite().optional(),
      max: z.number().finite().optional(),
    })
    .strict(),
  z
    .object({ op: z.literal("delete_if_equals"), path: safeFieldPathSchema, value: z.unknown() })
    .strict(),
]);

const requestRuleSchema = z
  .object({
    match: z
      .object({
        operation: z.enum(operations).optional(),
        upstream_model: z.string().min(1).max(200).optional(),
        fields: z
          .record(
            safeFieldPathSchema,
            z.union([z.string().max(1024), z.number(), z.boolean(), z.null()]),
          )
          .refine((fields) => Object.keys(fields).length <= 16)
          .optional(),
      })
      .strict()
      .refine(
        ({ operation, upstream_model, fields }) =>
          operation !== undefined ||
          upstream_model !== undefined ||
          Object.keys(fields ?? {}).length > 0,
        "A conditional request rule needs a match",
      ),
    headers: z
      .record(
        headerNameSchema.refine((name) => isProviderRuleHeader(name)),
        headerValueSchema,
      )
      .refine((headers) => Object.keys(headers).length <= 12)
      .optional(),
    body_transforms: z.array(bodyTransformRuleSchema).min(1).max(16).optional(),
  })
  .strict()
  .refine(
    ({ headers, body_transforms }) =>
      Object.keys(headers ?? {}).length > 0 || body_transforms !== undefined,
    "A conditional request rule needs a header or body transform",
  );

const tokenCountSchema = z.partialRecord(
  z.enum(protocols),
  z
    .object({
      path: endpointPathSchema(new Set(["encoded_model"])).refine(
        (path) => !/[?#\\]/.test(path),
        "Token count path must not contain a query, fragment or backslash",
      ),
      input_tokens_path: safeFieldPathSchema,
      timeout_ms: z.int().min(10).max(1000).optional(),
      request_transforms: z.array(bodyTransformRuleSchema).max(32).optional(),
    })
    .strict()
    .nullable(),
);

const responseTransformRuleSchema = z.discriminatedUnion("op", [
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

const errorMatchRuleSchema = z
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
    retry_kind: z.enum([
      "retryable",
      "rate_limit",
      "auth_error",
      "quota_depleted",
      "model_unavailable",
      "client_error",
    ]),
    health_scope: z.enum(["route", "channel", "account"]).optional(),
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

const usageAliasRuleSchema = z
  .object({
    target: z.enum([
      "input_tokens",
      "output_tokens",
      "cached_input_tokens",
      "cache_write_tokens",
      "cache_write_5m_tokens",
      "cache_write_1h_tokens",
      "reasoning_tokens",
      "requests",
      "images",
      "audio_ms",
      "audio_seconds",
      "video_ms",
      "video_seconds",
      "music_ms",
      "characters",
      "web_search_calls",
      "code_interpreter_sessions",
      "file_search_calls",
      "search_units",
      "pages",
      "image_input_tokens",
      "image_output_tokens",
      "audio_input_tokens",
      "audio_output_tokens",
      "video_input_tokens",
    ]),
    source_path: safeFieldPathSchema,
  })
  .strict();

const usageCachePartitionSchema = z
  .object({
    hit_field: safeFieldPathSchema,
    miss_field: safeFieldPathSchema.optional(),
    writes: z
      .object({
        total_fields: z.array(safeFieldPathSchema).min(1).max(4),
        ttl_5m_field: safeFieldPathSchema.optional(),
        ttl_1h_field: safeFieldPathSchema.optional(),
      })
      .strict()
      .optional(),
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

const pricingAttributePathsSchema = z.partialRecord(
  z.enum([
    "size",
    "quality",
    "background",
    "style",
    "resolution",
    "mode",
    "aspect_ratio",
    "has_audio",
    "response_format",
    "voice",
  ]),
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

const endpointTemplateSchema = z
  .object({
    path: safeEndpointPathSchema,
    protocol: z.enum(protocols).optional(),
    stream_path: streamEndpointPathSchema.optional(),
    stream_protocol: z.enum(protocols).optional(),
    query: z.record(z.string().min(1).max(64), z.string().max(256)).optional(),
    stream_query: z.record(z.string().min(1).max(64), z.string().max(256)).optional(),
  })
  .strict();

const mediaEventNameSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[^\r\n\0]+$/);
const mediaStreamImageSchema = z
  .object({ event: mediaEventNameSchema, data_path: safeFieldPathSchema.optional() })
  .strict();
const mediaStreamTerminalSchema = z.union([
  z.object({ event: mediaEventNameSchema }).strict(),
  z
    .object({
      path: safeFieldPathSchema,
      equals: z.union([z.string().max(128), z.number().int(), z.boolean()]),
    })
    .strict(),
]);

const providerErrorDiagnosticsSchema = z
  .object({
    code_path: safeFieldPathSchema.optional(),
    code_header: z
      .string()
      .max(64)
      .regex(/^(?:[a-z0-9]+-)*(?:error-code|errorcode|error-type|errortype)$/i)
      .optional(),
    request_id_header: z
      .string()
      .max(64)
      .regex(/^(?:[a-z0-9]+-)*(?:request-id|requestid|correlation-id|trace-id)$/i)
      .optional(),
    summaries: z
      .record(
        z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/),
        z
          .string()
          .min(1)
          .max(160)
          .regex(/^[^\p{Cc}\p{Cf}]+$/u),
      )
      .refine((values) => Object.keys(values).length <= 64)
      .optional(),
  })
  .strict()
  .refine((value) => value.code_path || value.code_header || value.request_id_header);

const effortNameSchema = z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/);
const reasoningProfileSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("unsupported") }).strict(),
  z
    .object({
      kind: z.literal("effort"),
      values: z.array(effortNameSchema).max(32).optional(),
      adaptive: z.boolean().optional(),
      can_disable: z.boolean().optional(),
      chat_disable_via: z.literal("thinking_disabled").optional(),
      adaptive_by_default: z.boolean().optional(),
    })
    .strict()
    .refine((profile) => {
      const supportsNone = profile.values?.includes("none");
      return (
        (profile.can_disable === undefined ||
          supportsNone === undefined ||
          profile.can_disable === supportsNone) &&
        (!profile.chat_disable_via || (profile.can_disable !== false && supportsNone !== false))
      );
    }),
  z
    .object({
      kind: z.literal("level"),
      adaptive_by_default: z.boolean().optional(),
      values: z
        .array(z.enum(["minimal", "low", "medium", "high", "xhigh"]))
        .min(1)
        .max(5),
    })
    .strict(),
  z
    .object({
      kind: z.literal("budget"),
      adaptive_by_default: z.boolean().optional(),
      minimum: z.number().int().min(1).max(2_147_483_647),
      can_disable: z.boolean(),
      budgets: z
        .record(effortNameSchema, z.number().int().min(1).max(2_147_483_647))
        .refine((values) => Object.keys(values).length <= 35 && !Object.hasOwn(values, "none"))
        .optional(),
    })
    .strict()
    .refine((profile) =>
      Object.values(profile.budgets ?? {}).every((value) => value >= profile.minimum),
    ),
]);
const aliasNameSchema = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/);
const aliasValueSchema = z.union([z.string().max(200), z.boolean(), z.null()]);
const aliasEndpointFields = { source: aliasNameSchema, target: safeFieldPathSchema };
const requestAliasSchema = z.union([
  z.object(aliasEndpointFields).strict(),
  z
    .object({
      ...aliasEndpointFields,
      when: z.union([
        aliasValueSchema,
        z.record(aliasNameSchema, aliasValueSchema).refine((value) => {
          const count = Object.keys(value).length;
          return count >= 1 && count <= 8;
        }),
      ]),
      value: aliasValueSchema,
    })
    .strict(),
]);

const requestAliasesSchema = z
  .partialRecord(z.enum(protocols), z.array(requestAliasSchema).max(32))
  .superRefine((aliases, ctx) => {
    for (const protocol of protocols) {
      const sources = new Set<string>();
      for (const [index, rule] of (aliases[protocol] ?? []).entries()) {
        if (sources.has(rule.source) || !validRequestParameterAlias(protocol, rule)) {
          ctx.addIssue({
            code: "custom",
            path: [protocol, index],
            message: "Alias source must be unique and the target must be a supported parameter",
          });
        }
        sources.add(rule.source);
      }
    }
  });

const modelProfileSchema = z
  .object({
    reasoning: reasoningProfileSchema.optional(),
    input_audio_formats: z
      .partialRecord(
        z.enum(audioInputProtocols),
        z.array(z.enum(audioInputFormats)).max(audioInputFormats.length),
      )
      .optional(),
    reasoning_by_protocol: z.partialRecord(z.enum(protocols), reasoningProfileSchema).optional(),
    request_aliases: requestAliasesSchema.optional(),
    parameters: z.partialRecord(z.enum(protocols), upstreamParameterPolicySchema).optional(),
    conditional_parameters: z
      .partialRecord(
        z.enum(protocols),
        z
          .array(
            z
              .object({
                path: safeFieldPathSchema,
                values: z.array(z.string().min(1).max(200)).min(1).max(32),
                policy: upstreamParameterPolicySchema,
              })
              .strict(),
          )
          .max(32),
      )
      .optional(),
  })
  .strict();

export const adapterOverridesSchema = z
  .object({
    extra_headers: z.record(headerNameSchema, headerValueSchema).optional(),
    query_params: z.record(z.string().min(1).max(64), z.string().max(256)).optional(),
    path_override: z
      .union([
        safeEndpointPathSchema,
        z
          .object({
            path: safeEndpointPathSchema,
            stream_path: streamEndpointPathSchema.optional(),
          })
          .strict(),
      ])
      .optional(),
    upstream_protocol: z
      .union([
        z.enum(protocols),
        z
          .object({
            protocol: z.enum(protocols),
            declarative_base_dialects: z
              .array(
                z.enum([
                  "openai_chat",
                  "openai_responses",
                  "anthropic_messages",
                  "gemini",
                  "passthrough",
                ]),
              )
              .min(1)
              .max(5),
          })
          .strict(),
      ])
      .optional(),
    request_transforms: z.array(bodyTransformRuleSchema).max(64).optional(),
    request_rules: z.array(requestRuleSchema).max(24).optional(),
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
    media_dialect: z.literal("minimax").optional(),
    reconciliation_evidence_required: z.boolean().optional(),
    reconciliation_response_id_path: safeFieldPathSchema.optional(),
    reconciliation_response_id_header: z
      .string()
      .max(64)
      .regex(/^(?:[A-Za-z0-9-]*-)?(?:request-id|requestid|correlation-id|trace-id)$/i)
      .optional(),
  })
  .strict();

export const channelAdapterConfigSchema = adapterOverridesSchema;

export const routeAdapterOverridesSchema = adapterOverridesSchema.extend({
  tokenizer: z
    .object({
      plugin_id: z.uuid(),
      mode: z.enum(["shadow", "billing"]).default("shadow"),
    })
    .strict()
    .optional(),
});

const wireDialectSchema = z.enum([
  "openai_chat",
  "openai_responses",
  "anthropic_messages",
  "gemini",
  "passthrough",
]);

const usageDialectSchema = z.enum(["openai", "anthropic", "gemini", "custom"]);

const streamFramingSchema = z.enum(["sse", "bedrock_eventstream"]);

const asyncTaskProviderConfigSchema = z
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

const endpointKeySet = new Set<string>([...operations, "default"]);

const modelProfilesSchema = z
  .record(z.string().regex(/^(?:\*|[A-Za-z0-9][A-Za-z0-9_./:@-]{0,199})$/), modelProfileSchema)
  .refine((values) => Object.keys(values).length <= 160);

export const declarativeProviderConfigSchema = z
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
    request_rules: z.array(requestRuleSchema).max(24).optional(),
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
    reasoning_field: safeFieldPathSchema.optional(),
    backfill_missing_reasoning_on_tool_turns: z.boolean().optional(),
    strip_custom_tool_type: z.boolean().optional(),
    media_dialect: z.literal("minimax").optional(),
    async_task_config: asyncTaskProviderConfigSchema.optional(),
  })
  .strict();

export const completeDeclarativeProviderConfigSchema = declarativeProviderConfigSchema.refine(
  ({ auth, request_rules }) =>
    !request_rules?.some((rule) =>
      Object.keys(rule.headers ?? {}).some((header) => !isProviderRuleHeader(header, auth)),
    ),
  "Conditional request rules cannot change the provider authentication headers",
);

export const wasmProviderConfigSchema = z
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
      .array(z.enum(["adapt_request", "adapt_response", "adapt_stream_event"]))
      .min(1)
      .max(3)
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
