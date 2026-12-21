import { z } from "zod";
import { binaryResponseOperations, operations } from "@gateway/ai/values";
import {
  assertSafeFieldPath,
  isCompatibleBinaryResponse,
  isForbiddenPathSegment,
  isKnownRequestParameter,
  isProviderRuleHeader,
  type BinaryResponseConfig,
  type BodyTransformRule,
  type MessagesCompatConfig,
  type ProviderErrorDiagnostics,
  type ProviderRequestRule,
} from "@gateway/ai";

type WithUndefinedOptional<T> = T extends readonly (infer U)[]
  ? readonly WithUndefinedOptional<U>[]
  : T extends (...args: never[]) => unknown
    ? T
    : T extends object
      ? {
          [K in keyof T]: undefined extends T[K]
            ? WithUndefinedOptional<Exclude<T[K], undefined>> | undefined
            : WithUndefinedOptional<T[K]>;
        }
      : T;

type NonUnknownRequiredKeys<T> = {
  [K in keyof T]-?: unknown extends T[K]
    ? never
    : Record<never, never> extends Pick<T, K>
      ? never
      : K;
}[keyof T];

type SameSet<A, B> = [Exclude<A, B>, Exclude<B, A>] extends [never, never] ? true : false;

type ExactObjectShape<Expected, Output> =
  SameSet<keyof Expected, keyof Output> extends true
    ? SameSet<NonUnknownRequiredKeys<Expected>, NonUnknownRequiredKeys<Output>>
    : false;

export type ExactSchemaFor<Expected, Output> =
  ExactObjectShape<Expected, Output> extends true
    ? z.ZodType<WithUndefinedOptional<Expected>>
    : never;

type ExactUnionBranches<Expected, Output, Tag extends keyof Expected & keyof Output> =
  SameSet<Expected[Tag], Output[Tag]> extends true
    ? {
        [V in Expected[Tag] & PropertyKey]: ExactObjectShape<
          Extract<Expected, Record<Tag, V>>,
          Extract<Output, Record<Tag, V>>
        >;
      }[Expected[Tag] & PropertyKey] extends true
      ? true
      : false
    : false;

export type ExactDiscriminatedUnionSchemaFor<
  Expected,
  Output,
  Tag extends keyof Expected & keyof Output,
> =
  ExactUnionBranches<Expected, Output, Tag> extends true
    ? z.ZodType<WithUndefinedOptional<Expected>>
    : never;

export const headerNameSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

export const headerValueSchema = z
  .string()
  .max(2048)
  .regex(/^[\t\x20-\x7e]*$/, "Header value must contain only printable ASCII characters");

export const safeFieldPathSchema = z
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

function hasSafeTemplateKeys(value: unknown, depth = 0): boolean {
  if (depth > 4) return false;
  if (value === null || typeof value !== "object") return true;
  if (Array.isArray(value)) return value.every((item) => hasSafeTemplateKeys(item, depth + 1));
  for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
    if (!key || key.length > 64 || isForbiddenPathSegment(key)) return false;
    if (!hasSafeTemplateKeys(nested, depth + 1)) return false;
  }
  return true;
}

const mapScalarSchema = z.union([z.string().max(256), z.number().finite(), z.boolean()]);

const rawBodyTransformArrayItemSchema = z
  .object({
    from: safeFieldPathSchema,
    template: z
      .record(z.string().min(1).max(64), z.unknown())
      .refine((tpl) => Object.keys(tpl).length <= 16 && hasSafeTemplateKeys(tpl)),
    value_path: safeFieldPathSchema,
    trim: z.boolean().optional(),
    optional: z.boolean().optional(),
  })
  .strict();

type BodyTransformArrayItem = Extract<BodyTransformRule, { op: "build_array" }>["items"][number];
const bodyTransformArrayItemSchema = rawBodyTransformArrayItemSchema satisfies ExactSchemaFor<
  BodyTransformArrayItem,
  z.output<typeof rawBodyTransformArrayItemSchema>
>;

const rawBodyTransformRuleSchema = z.discriminatedUnion("op", [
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
      to: safeFieldPathSchema.optional(),
      min: z.number().finite().optional(),
      max: z.number().finite().optional(),
      default: z.number().finite().optional(),
      overwrite: z.boolean().optional(),
    })
    .strict()
    .refine((r) => r.min === undefined || r.max === undefined || r.min <= r.max, {
      message: "clamp min cannot exceed max",
    })
    .refine(
      (r) =>
        r.default === undefined ||
        ((r.min === undefined || r.default >= r.min) &&
          (r.max === undefined || r.default <= r.max)),
      { message: "clamp default must stay within min and max" },
    )
    .refine((r) => r.overwrite !== false || (r.to !== undefined && r.to !== r.path), {
      message: "clamp overwrite=false requires a distinct target path",
    }),
  z
    .object({ op: z.literal("delete_if_equals"), path: safeFieldPathSchema, value: z.unknown() })
    .strict(),
  z
    .object({
      op: z.literal("map_value"),
      from: safeFieldPathSchema,
      to: safeFieldPathSchema,
      map: z
        .record(z.string().min(1).max(128), mapScalarSchema)
        .refine((entries) => Object.keys(entries).length >= 1 && Object.keys(entries).length <= 64),
      case_insensitive: z.boolean().optional(),
      fallback: z.enum(["none", "source", "default"]).optional(),
      default: mapScalarSchema.optional(),
      overwrite: z.boolean().optional(),
    })
    .strict()
    .refine((r) => r.fallback !== "default" || r.default !== undefined, {
      message: "map_value fallback=default requires a default value",
    })
    .refine(
      (r) => {
        if (!r.case_insensitive) return true;
        const keys = Object.keys(r.map).map((key) => key.toLowerCase());
        return new Set(keys).size === keys.length;
      },
      { message: "case_insensitive map_value cannot have colliding keys" },
    ),
  z
    .object({
      op: z.literal("coerce_integer"),
      from: safeFieldPathSchema,
      to: safeFieldPathSchema,
      min: z.number().int().optional(),
      max: z.number().int().optional(),
      round: z.boolean().optional(),
      overwrite: z.boolean().optional(),
    })
    .strict()
    .refine((r) => r.min === undefined || r.max === undefined || r.min <= r.max, {
      message: "coerce_integer min cannot exceed max",
    }),
  z
    .object({
      op: z.literal("build_array"),
      to: safeFieldPathSchema,
      overwrite: z.boolean().optional(),
      items: z.array(bodyTransformArrayItemSchema).min(1).max(8),
    })
    .strict(),
]);

export const bodyTransformRuleSchema =
  rawBodyTransformRuleSchema satisfies ExactDiscriminatedUnionSchemaFor<
    BodyTransformRule,
    z.output<typeof rawBodyTransformRuleSchema>,
    "op"
  >;

const rawRequestRuleArrayAllSchema = z
  .object({
    path: safeFieldPathSchema,
    field: safeFieldPathSchema,
    equals: mapScalarSchema,
  })
  .strict();

const requestRuleArrayAllSchema = rawRequestRuleArrayAllSchema satisfies ExactSchemaFor<
  NonNullable<ProviderRequestRule["match"]["array_all"]>,
  z.output<typeof rawRequestRuleArrayAllSchema>
>;

const rawRequestRuleMatchSchema = z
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
    present: z.array(safeFieldPathSchema).min(1).max(8).optional(),
    string_fields: z.array(safeFieldPathSchema).min(1).max(8).optional(),
    absent: z.array(safeFieldPathSchema).min(1).max(8).optional(),
    array_all: requestRuleArrayAllSchema.optional(),
  })
  .strict()
  .refine(
    ({ operation, upstream_model, fields, present, string_fields, absent, array_all }) =>
      operation !== undefined ||
      upstream_model !== undefined ||
      Object.keys(fields ?? {}).length > 0 ||
      (present?.length ?? 0) > 0 ||
      (string_fields?.length ?? 0) > 0 ||
      (absent?.length ?? 0) > 0 ||
      array_all !== undefined,
    "A conditional request rule needs a match",
  );

const requestRuleMatchSchema = rawRequestRuleMatchSchema satisfies ExactSchemaFor<
  ProviderRequestRule["match"],
  z.output<typeof rawRequestRuleMatchSchema>
>;

const rawRequestRuleSchema = z
  .object({
    match: requestRuleMatchSchema,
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

export const requestRuleSchema = rawRequestRuleSchema satisfies ExactSchemaFor<
  ProviderRequestRule,
  z.output<typeof rawRequestRuleSchema>
>;

const rawProviderErrorDiagnosticsSchema = z
  .object({
    code_path: safeFieldPathSchema.optional(),
    ok_values: z
      .array(z.union([z.string().max(64), z.int()]))
      .min(1)
      .max(16)
      .optional(),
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
  .refine((value) => value.code_path || value.code_header || value.request_id_header)
  .refine((value) => !value.ok_values || Boolean(value.code_path));

export const providerErrorDiagnosticsSchema =
  rawProviderErrorDiagnosticsSchema satisfies ExactSchemaFor<
    ProviderErrorDiagnostics,
    z.output<typeof rawProviderErrorDiagnosticsSchema>
  >;

const rawMessagesCompatSchema = z
  .object({
    envelope_field: z
      .string()
      .regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/)
      .refine((field) => !isForbiddenPathSegment(field), {
        message: "envelope_field cannot target prototype properties",
      })
      .refine((field) => !isKnownRequestParameter(field), {
        message: "envelope_field cannot override standard protocol parameters",
      }),
    effort_values: z
      .array(z.enum(["minimal", "low", "medium", "high", "xhigh", "max"]))
      .min(1)
      .max(6),
    prefix_reasoning_history: z.boolean(),
  })
  .strict();

export const messagesCompatSchema = rawMessagesCompatSchema satisfies ExactSchemaFor<
  MessagesCompatConfig,
  z.output<typeof rawMessagesCompatSchema>
>;

const formatKeySchema = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,31}$/);
const mimeTypeSchema = z.string().regex(/^[a-z0-9][a-z0-9.+-]{0,63}\/[a-z0-9][a-z0-9.+-]{0,63}$/);

const rawBinaryResponseSchema = z
  .object({
    operation: z.enum(binaryResponseOperations),
    when_request_present: z.array(safeFieldPathSchema).min(1).max(8).optional(),
    when_request_strings: z.array(safeFieldPathSchema).min(1).max(8).optional(),
    when_request_absent: z.array(safeFieldPathSchema).min(1).max(8).optional(),
    data_path: safeFieldPathSchema,
    encoding: z.enum(["hex", "base64"]),
    request_format_path: safeFieldPathSchema.optional(),
    default_format: formatKeySchema,
    upstream_format_path: safeFieldPathSchema.optional(),
    upstream_encoding_path: safeFieldPathSchema.optional(),
    reported_format_path: safeFieldPathSchema.optional(),
    formats: z
      .record(formatKeySchema, mimeTypeSchema)
      .refine((entries) => Object.keys(entries).length >= 1 && Object.keys(entries).length <= 16),
  })
  .strict()
  .refine((cfg) => Object.hasOwn(cfg.formats, cfg.default_format), {
    message: "binary_response.default_format must be present in formats",
  })
  .refine(
    isCompatibleBinaryResponse,
    "Binary response requires non-overlapping paths and audio or octet-stream media types",
  );

export const binaryResponseSchema = rawBinaryResponseSchema satisfies ExactSchemaFor<
  BinaryResponseConfig,
  z.output<typeof rawBinaryResponseSchema>
>;
