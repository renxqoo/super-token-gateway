import type { GatewayClient } from "./gateway-client.ts";
import {
  ENTERPRISE_ALLOCATION_QUERY_PATH,
  ENTERPRISE_MEMBER_QUOTA_QUERY_PATH,
  GatewayError,
  enterpriseMemberQuotaResponseSchema,
  incompatibleGatewayConsoleApi,
  type EnterpriseAllocationQuery,
  type EnterpriseMemberQuotaResponse,
} from "@gateway/contracts";
import { z } from "zod";

const grantReceipt = z.object({
  id: z.uuid(),
  member_id: z.uuid(),
  actor_id: z.uuid(),
  amount_atoms: z.string(),
  available_atoms: z.string(),
  expires_at: z.iso.datetime().nullable(),
  reason: z.string(),
  replayed: z.boolean(),
});
const revocationReceipt = z.object({
  id: z.uuid(),
  operation_id: z.uuid(),
  revoked: z.literal(true),
  replayed: z.boolean(),
});

function invalidAllocationReceipt() {
  return new GatewayError(
    502,
    "gateway_invalid_response",
    "Gateway allocation receipt does not match",
  );
}

export function createEnterpriseGatewayClient(gateway: Pick<GatewayClient, "request">) {
  async function requestEnterpriseContract<T>(path: string, body: unknown): Promise<T> {
    try {
      return await gateway.request<T>("auditor", "POST", path, body);
    } catch (error) {
      if (
        error instanceof GatewayError &&
        error.status === 404 &&
        error.code === "gateway_upstream_error"
      ) {
        throw incompatibleGatewayConsoleApi();
      }
      throw error;
    }
  }

  return {
    enableEnterpriseAllocations(accountId: string) {
      return gateway.request<{ enabled: boolean }>(
        "security",
        "PUT",
        `/internal/v1/console/billing-accounts/${accountId}/enterprise`,
        {},
      );
    },

    applyEnterpriseMember(
      accountId: string,
      memberId: string,
      userId: string,
      active: boolean,
      suspended: boolean,
      sourceRevision: number,
    ) {
      return gateway.request<{
        member_id: string;
        active: boolean;
        suspended: boolean;
        source_revision: number;
      }>(
        "security",
        "PUT",
        `/internal/v1/console/billing-accounts/${accountId}/enterprise/members/${memberId}`,
        { user_id: userId, active, suspended, source_revision: sourceRevision },
      );
    },

    getEnterpriseAllocations(accountId: string, input: EnterpriseAllocationQuery) {
      return requestEnterpriseContract<{
        currency: string;
        items: Record<string, unknown>[];
        total: number;
        total_granted_atoms?: string;
        limit: number;
        offset: number;
      }>(ENTERPRISE_ALLOCATION_QUERY_PATH.replace(":billingAccountId", accountId), input);
    },

    async grantEnterpriseAllocation(
      accountId: string,
      body: {
        operation_id: string;
        actor_id: string;
        member_id: string;
        amount_atoms: string;
        expires_at: string | null;
        reason: string;
        replay_only: boolean;
      },
    ) {
      const result = grantReceipt.safeParse(
        await gateway.request<unknown>(
          "finance",
          "POST",
          `/internal/v1/console/billing-accounts/${accountId}/enterprise/allocations`,
          body,
        ),
      );
      if (!result.success) throw invalidAllocationReceipt();
      const receipt = result.data;
      if (
        receipt.id !== body.operation_id.toLowerCase() ||
        receipt.member_id !== body.member_id ||
        receipt.actor_id !== body.actor_id ||
        receipt.amount_atoms !== body.amount_atoms ||
        receipt.available_atoms !== body.amount_atoms ||
        receipt.reason !== body.reason ||
        (receipt.expires_at && Date.parse(receipt.expires_at)) !==
          (body.expires_at && Date.parse(body.expires_at))
      ) {
        throw invalidAllocationReceipt();
      }
      return receipt;
    },

    async revokeEnterpriseAllocation(
      accountId: string,
      allocationId: string,
      body: {
        operation_id: string;
        actor_id: string;
        reason: string;
        excluded_member_id?: string;
      },
    ) {
      const result = revocationReceipt.safeParse(
        await gateway.request<unknown>(
          "finance",
          "POST",
          `/internal/v1/console/billing-accounts/${accountId}/enterprise/allocations/${allocationId}/revoke`,
          body,
        ),
      );
      if (
        !result.success ||
        result.data.id !== allocationId ||
        result.data.operation_id !== body.operation_id.toLowerCase()
      ) {
        throw invalidAllocationReceipt();
      }
      return result.data;
    },

    async getEnterpriseMemberQuotas(
      accountId: string,
      memberIds: string[],
    ): Promise<EnterpriseMemberQuotaResponse> {
      const raw = await requestEnterpriseContract<unknown>(
        ENTERPRISE_MEMBER_QUOTA_QUERY_PATH.replace(":billingAccountId", accountId),
        { member_ids: memberIds },
      );
      const parsed = enterpriseMemberQuotaResponseSchema.safeParse(raw);
      if (!parsed.success) {
        throw new GatewayError(
          502,
          "gateway_invalid_response",
          "Gateway member quota response is invalid",
        );
      }
      return parsed.data;
    },

    getEnterpriseBalance(accountId: string, memberId?: string, selfMemberId?: string) {
      const qs = new URLSearchParams();
      if (memberId) qs.set("member_id", memberId);
      if (selfMemberId) qs.set("self_member_id", selfMemberId);
      const query = qs.toString() ? `?${qs.toString()}` : "";
      return gateway.request<Record<string, unknown>>(
        "auditor",
        "GET",
        `/internal/v1/console/billing-accounts/${accountId}/enterprise/balance${query}`,
      );
    },

    getEnterpriseAllocationOperation(accountId: string, operationId: string, memberId?: string) {
      const query = memberId ? `?member_id=${encodeURIComponent(memberId)}` : "";
      return gateway.request(
        "auditor",
        "GET",
        `/internal/v1/console/billing-accounts/${accountId}/enterprise/allocations/operations/${operationId}${query}`,
      );
    },
  };
}
