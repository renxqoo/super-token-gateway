import { z } from "zod";
import {
  requestPolicySchema,
  routeAdapterOverridesSchema,
  routeOperationAllowlistSchema,
  routeRetryPolicySchema,
} from "@gateway/contracts";

export const createRouteSchema = z
  .object({
    model_name: z.string().min(1).max(150),
    channel_id: z.uuid(),
    upstream_model: z.string().min(1).max(200),
    operation_allowlist: routeOperationAllowlistSchema.default(null),
    priority: z.number().int().min(0).max(1000).default(0),
    weight: z.number().positive().max(1000).default(1),
    billing_price_id: z.uuid().optional(),
    cost_version_id: z.uuid().optional(),
    billing_template_id: z.uuid().optional(),
    cost_template_id: z.uuid().optional(),
    request_policy: requestPolicySchema.default({}),
    adapter_overrides: routeAdapterOverridesSchema.default({}),
    retry_policy: routeRetryPolicySchema.default({}),
    enabled: z.boolean().default(true),
  })
  .strict();

export const updateRouteSchema = z
  .object({
    expected_revision: z.number().int().nonnegative().optional(),
    channel_id: z.uuid().optional(),
    upstream_model: z.string().min(1).max(200).optional(),
    operation_allowlist: routeOperationAllowlistSchema.optional(),
    priority: z.number().int().min(0).max(1000).optional(),
    weight: z.number().positive().max(1000).optional(),
    billing_price_id: z.uuid().optional(),
    cost_version_id: z.uuid().optional(),
    billing_template_id: z.uuid().optional(),
    cost_template_id: z.uuid().optional(),
    request_policy: requestPolicySchema.optional(),
    adapter_overrides: routeAdapterOverridesSchema.optional(),
    retry_policy: routeRetryPolicySchema.optional(),
    enabled: z.boolean().optional(),
  })
  .strict();
