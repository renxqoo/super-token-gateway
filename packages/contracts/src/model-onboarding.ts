import { z } from "zod";
import { simulatePricingSchema } from "./pricing-simulation.ts";
import type { ConfigReleaseNode } from "./route-releases.ts";
import { operationListSchema, routeOperationAllowlistSchema } from "./routing-operations.ts";

const uuid = z.uuid().transform((id) => id.toLowerCase());
const modelName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,149}$/);

const onboardingModelSchema = z
  .object({
    name: modelName,
    display_name: z.string().trim().min(1).max(150),
    provider_brand: z.string().trim().min(1).max(80).default("gateway"),
    description: z.string().max(2000).default(""),
    context_length: z.number().int().min(1).max(100_000_000).nullable().optional(),
    max_output_tokens: z.number().int().min(1).max(10_000_000).default(32_768),
    operations: operationListSchema,
    routing_strategy: z.enum(["WEIGHTED", "ROUND_ROBIN", "LEAST_LATENCY"]).default("WEIGHTED"),
    tags: z.array(z.string().min(1).max(40)).max(32).default([]),
    is_public: z.boolean().default(true),
  })
  .strict()
  .refine(
    ({ context_length, max_output_tokens }) =>
      context_length === undefined ||
      context_length === null ||
      context_length >= max_output_tokens,
    { path: ["context_length"], message: "Context length must cover maximum output tokens" },
  );

export const modelOnboardingSchema = z
  .object({
    id: uuid,
    expected_epoch: z.number().int().nonnegative(),
    model: onboardingModelSchema,
    billing_price_id: uuid,
    deployments: z
      .array(
        z
          .object({
            id: uuid,
            channel_id: uuid,
            upstream_model: z.string().min(1).max(200),
            operation_allowlist: routeOperationAllowlistSchema.optional(),
            cost_version_id: uuid,
            priority: z.number().int().min(0).max(1000).default(0),
            weight: z.number().positive().max(1000).default(1),
          })
          .strict(),
      )
      .min(1)
      .max(32),
  })
  .strict()
  .refine(
    ({ deployments }) => new Set(deployments.map(({ id }) => id)).size === deployments.length,
    {
      path: ["deployments"],
      message: "Deployment identifiers must be distinct",
    },
  )
  .superRefine(({ model, deployments }, ctx) => {
    const declared = new Set(model.operations);
    const covered = new Set<(typeof model.operations)[number]>();
    for (const [index, deployment] of deployments.entries()) {
      const effective = deployment.operation_allowlist ?? model.operations;
      if (effective.some((operation) => !declared.has(operation))) {
        ctx.addIssue({
          code: "custom",
          path: ["deployments", index, "operation_allowlist"],
          message: "Deployment operations must belong to the model",
        });
      }
      for (const operation of effective) covered.add(operation);
    }
    if (model.operations.some((operation) => !covered.has(operation))) {
      ctx.addIssue({
        code: "custom",
        path: ["deployments"],
        message: "Deployments must cover all model operations",
      });
    }
  });

const modelOnboardingQuoteSchema = simulatePricingSchema
  .omit({ model: true, channel_id: true, upstream_account_id: true, customer_group_id: true })
  .extend({
    route_id: uuid,
    billing_account_id: uuid.optional(),
  });

export const modelOnboardingPreviewSchema = z
  .object({ release: modelOnboardingSchema, quote: modelOnboardingQuoteSchema })
  .strict();

export type ModelOnboardingInput = z.output<typeof modelOnboardingSchema>;
export type ModelOnboardingPreviewInput = z.output<typeof modelOnboardingPreviewSchema>;
export type ModelOnboardingResult = {
  id: string;
  model_name: string;
  config_epoch: number;
  expected_nodes: string[];
  local_applied_epoch: number;
  nodes: ConfigReleaseNode[];
  customer_price_id: string;
  observed_revisions: { model: number | null; routes: Record<string, number> } | null;
  current_configuration: "PENDING" | "ACTIVE" | "CHANGED";
};

export type GatewayModelOnboardingResult = ModelOnboardingResult & { request_digest: string };
