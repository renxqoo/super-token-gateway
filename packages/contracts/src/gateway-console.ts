import { z } from "zod";
import { GatewayError } from "./errors.ts";

export const GATEWAY_CONSOLE_CONTRACT_REVISION = 1;
export const GATEWAY_CONSOLE_CONTRACT_PATH = "/internal/v1/console-contract";
export const GATEWAY_INCOMPATIBLE_API = "gateway_incompatible_api";
export const ENTERPRISE_ALLOCATION_QUERY_PATH =
  "/internal/v1/console/billing-accounts/:billingAccountId/enterprise/allocations/query";

export const enterpriseAllocationQuerySchema = z.strictObject({
  member_id: z.uuid().optional(),
  member_ids: z.array(z.uuid()).optional(),
  limit: z.number().int().min(1).max(200).default(50),
  offset: z.number().int().min(0).max(1_000_000).default(0),
});

export type EnterpriseAllocationQuery = z.output<typeof enterpriseAllocationQuerySchema>;

export function incompatibleGatewayConsoleApi(): GatewayError {
  return new GatewayError(
    503,
    GATEWAY_INCOMPATIBLE_API,
    "Run matching Gateway and Console versions",
  );
}
