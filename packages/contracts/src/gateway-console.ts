import { z } from "zod";
import { GatewayError } from "./errors.ts";

export const GATEWAY_CONSOLE_CONTRACT_REVISION = 11;
export const GATEWAY_CONSOLE_CONTRACT_PATH = "/internal/v1/console-contract";
export const GATEWAY_INCOMPATIBLE_API = "gateway_incompatible_api";
export const ENTERPRISE_ALLOCATION_QUERY_PATH =
  "/internal/v1/console/billing-accounts/:billingAccountId/enterprise/allocations/query";
export const ENTERPRISE_MEMBER_QUOTA_QUERY_PATH =
  "/internal/v1/console/billing-accounts/:billingAccountId/enterprise/member-quotas/query";

export const enterpriseAllocationQuerySchema = z.strictObject({
  member_id: z.uuid().optional(),
  member_ids: z.array(z.uuid()).optional(),
  limit: z.number().int().min(1).max(200).default(50),
  offset: z.number().int().min(0).max(1_000_000).default(0),
});

export type EnterpriseAllocationQuery = z.output<typeof enterpriseAllocationQuerySchema>;

export const enterpriseMemberQuotaQuerySchema = z.strictObject({
  member_ids: z.array(z.uuid()).min(1).max(200),
});

const nonNegativeAtomsString = z.string().regex(/^(0|[1-9][0-9]{0,37})$/);

export const enterpriseMemberQuotaItemSchema = z.strictObject({
  member_id: z.uuid(),
  available_atoms: nonNegativeAtomsString,
  spent_atoms: nonNegativeAtomsString,
  total_granted_atoms: nonNegativeAtomsString,
});

export const enterpriseMemberQuotaResponseSchema = z.strictObject({
  currency: z.string().min(1),
  items: z.array(enterpriseMemberQuotaItemSchema),
});

export type EnterpriseMemberQuota = {
  available_atoms: string;
  spent_atoms: string;
  total_granted_atoms: string;
};

export type EnterpriseMemberQuotaResponse = z.output<typeof enterpriseMemberQuotaResponseSchema>;

export function incompatibleGatewayConsoleApi(): GatewayError {
  return new GatewayError(
    503,
    GATEWAY_INCOMPATIBLE_API,
    "Run matching Gateway and Console versions",
  );
}
