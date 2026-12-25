import { z } from "zod";
import {
  pricingAttributeKeys,
  protocols,
  streamFramings,
  usageAliasTargets,
  usageDialects,
  wireDialects,
} from "@gateway/ai/values";
import {
  assertSafeEndpointTemplate,
  assertSafeRelativePath,
  type DeclarativeProviderConfig,
  type EndpointTemplate,
  type ProviderAdapterOverrides,
  type UsageAliasRule,
} from "@gateway/ai";
import { authSchemeSchema } from "./provider-auth-schemas.ts";
import {
  bodyTransformRuleSchema,
  safeFieldPathSchema,
  type ExactSchemaFor,
} from "./provider-rule-schemas.ts";

export const endpointPathSchema = (allowed?: ReadonlySet<string>, maxLength = 512) =>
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

export const safeEndpointPathSchema = endpointPathSchema();
export const streamEndpointPathSchema = endpointPathSchema(undefined, 667);
export const asyncTaskQueryPathSchema = endpointPathSchema(new Set(["task_id"])).refine(
  (path) => !path.includes("#"),
  "Task query paths cannot contain fragments",
);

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

export const modelListProbeSchema = rawModelListProbeSchema satisfies ExactSchemaFor<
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

export const tokenCountSchema = z.partialRecord(
  z.enum(protocols),
  tokenCountEntrySchema.nullable(),
);

const rawUsageAliasRuleSchema = z
  .object({
    target: z.enum(usageAliasTargets),
    source_path: safeFieldPathSchema,
  })
  .strict();

export const usageAliasRuleSchema = rawUsageAliasRuleSchema satisfies ExactSchemaFor<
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

export const usageCachePartitionSchema = rawUsageCachePartitionSchema satisfies ExactSchemaFor<
  UsageCachePartitionContract,
  z.output<typeof rawUsageCachePartitionSchema>
>;

export const pricingAttributePathsSchema = z.partialRecord(
  z.enum(pricingAttributeKeys),
  safeFieldPathSchema,
);

export const textInputControlsSchema = z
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

export const endpointTemplateSchema = rawEndpointTemplateSchema satisfies ExactSchemaFor<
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
export const mediaStreamImageSchema = rawMediaStreamImageSchema satisfies ExactSchemaFor<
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
export const mediaStreamTerminalSchema = z.union([
  rawMediaStreamTerminalEventSchema satisfies ExactSchemaFor<
    Extract<MediaStreamTerminalContract, { event: string }>,
    z.output<typeof rawMediaStreamTerminalEventSchema>
  >,
  rawMediaStreamTerminalPathSchema satisfies ExactSchemaFor<
    Extract<MediaStreamTerminalContract, { path: string }>,
    z.output<typeof rawMediaStreamTerminalPathSchema>
  >,
]);

export const wireDialectSchema = z.enum(wireDialects);
export const usageDialectSchema = z.enum(usageDialects);
export const streamFramingSchema = z.enum(streamFramings);

const rawPathOverrideObjectSchema = z
  .object({
    path: safeEndpointPathSchema,
    stream_path: streamEndpointPathSchema.optional(),
  })
  .strict();

export const pathOverrideObjectSchema = rawPathOverrideObjectSchema satisfies ExactSchemaFor<
  Extract<NonNullable<ProviderAdapterOverrides["path_override"]>, object>,
  z.output<typeof rawPathOverrideObjectSchema>
>;

const rawUpstreamProtocolObjectSchema = z
  .object({
    protocol: z.enum(protocols),
    declarative_base_dialects: z.array(wireDialectSchema).min(1).max(wireDialects.length),
  })
  .strict();

export const upstreamProtocolObjectSchema =
  rawUpstreamProtocolObjectSchema satisfies ExactSchemaFor<
    Extract<NonNullable<ProviderAdapterOverrides["upstream_protocol"]>, object>,
    z.output<typeof rawUpstreamProtocolObjectSchema>
  >;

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

export const asyncTaskProviderConfigSchema =
  rawAsyncTaskProviderConfigSchema satisfies ExactSchemaFor<
    NonNullable<DeclarativeProviderConfig["async_task_config"]>,
    z.output<typeof rawAsyncTaskProviderConfigSchema>
  >;
