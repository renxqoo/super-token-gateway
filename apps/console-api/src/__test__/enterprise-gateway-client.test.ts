import { describe, expect, test } from "bun:test";
import { GatewayError } from "@gateway/contracts";
import { createEnterpriseGatewayClient } from "../enterprise-gateway-client.ts";

describe("createEnterpriseGatewayClient contract guards", () => {
  const accountId = "11111111-1111-4111-8111-111111111111";
  const memberId = "22222222-2222-4222-8222-222222222222";

  test.each(["allocations", "quotas"] as const)(
    "symptom: 404 gateway_upstream_error on %s maps to 503 gateway_incompatible_api while 404 not_found passes through",
    async (endpoint) => {
      const invoke = (err: GatewayError) => {
        const client = createEnterpriseGatewayClient({
          request: async () => {
            throw err;
          },
        });
        return endpoint === "allocations"
          ? client.getEnterpriseAllocations(accountId, { limit: 20, offset: 0 })
          : client.getEnterpriseMemberQuotas(accountId, [memberId]);
      };

      await expect(
        invoke(new GatewayError(404, "gateway_upstream_error", "404 Not Found")),
      ).rejects.toMatchObject({ status: 503, code: "gateway_incompatible_api" });

      await expect(
        invoke(new GatewayError(404, "not_found", "Enterprise account not found")),
      ).rejects.toMatchObject({ status: 404, code: "not_found" });
    },
  );

  test.each([
    { label: "missing items", payload: { currency: "USD" } },
    {
      label: "invalid member_id",
      payload: {
        currency: "USD",
        items: [
          { member_id: "bad", available_atoms: "0", spent_atoms: "0", total_granted_atoms: "0" },
        ],
      },
    },
    {
      label: "negative atoms",
      payload: {
        currency: "USD",
        items: [
          {
            member_id: memberId,
            available_atoms: "-1",
            spent_atoms: "0",
            total_granted_atoms: "0",
          },
        ],
      },
    },
  ])(
    "symptom: malformed member quota response ($label) raises 502 gateway_invalid_response",
    async ({ payload }) => {
      const client = createEnterpriseGatewayClient({
        request: async () => payload as never,
      });
      await expect(client.getEnterpriseMemberQuotas(accountId, [memberId])).rejects.toMatchObject({
        status: 502,
        code: "gateway_invalid_response",
      });
    },
  );
});
