import { operations } from "@gateway/ai/values";
import { z } from "zod";

export const operationListSchema = z
  .array(z.enum(operations))
  .min(1)
  .max(operations.length)
  .refine((values) => new Set(values).size === values.length, "Operations must be distinct");

export const routeOperationAllowlistSchema = operationListSchema.nullable();
