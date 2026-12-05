import { expect, test } from "bun:test";
import { adminAccess, customerAccess, h, submitFundedVideo } from "./console-billing-fixture.ts";
import { getAsyncTaskFixture } from "./ledger-fixture.ts";

export function registerManualVideoRefundCases() {
  test.each([
    { automaticRef: 5000, separate: 0, sameReason: false },
    { automaticRef: 1000, separate: 0, sameReason: false },
    { automaticRef: 1000, separate: 0, sameReason: true },
    { automaticRef: 4999, separate: 1, sameReason: true },
    { automaticRef: 1, separate: 4998, sameReason: true },
    { automaticRef: 1, separate: 1, sameReason: false },
  ] as const)(
    "symptom: a manual refund using the automatic reference ($automaticRef with $separate refunded separately, same reason=$sameReason) mislabels the receipt",
    async ({ automaticRef, separate, sameReason }) => {
      const { accountId, headers, taskId, upstreamId } = await submitFundedVideo(
        "Manual Video Refund",
        `manual-video-refund-${automaticRef}-${separate}-${sameReason}`,
      );
      const task = (await getAsyncTaskFixture(h.gwDb, taskId))!;
      expect(task.charge_id).toBeTruthy();
      const refund = async (ref: string, amount: number, reason: string) => {
        const manual = await h.adminApi<{ operation_id: string }>(
          "POST",
          `/admin/v1/finance/charges/${task.charge_id}/refunds`,
          adminAccess,
          { external_ref: ref, amount_atoms: String(amount), reason },
        );
        expect(manual.status).toBe(200);
        expect(manual.data.operation_id).toBeTruthy();
        return manual.data.operation_id;
      };
      const manualIds = [
        await refund(
          `auto-refund:async-task:${taskId}`,
          automaticRef,
          sameReason
            ? "Verified upstream system failure (5001)"
            : "Manual refund before provider polling",
        ),
      ];
      if (separate) manualIds.push(await refund("partial-refund", separate, "Separate refund"));
      const refunded = automaticRef + separate;
      const eligibility = refunded === 5000 ? "NOT_APPLICABLE" : "MANUAL_REVIEW";
      h.videoStates.set(upstreamId, { body: { status: "Fail", error_code: 5001 } });
      try {
        for (let i = 0; i < 2; i++) {
          const polled = await fetch(`${h.gatewayPublicUrl}/v1/videos/${taskId}`, { headers });
          expect(polled.status).toBe(200);
          expect(await polled.json()).toMatchObject({
            status: "FAILED",
            refund_eligibility: eligibility,
            refund_id: null,
          });
        }
        const [charge] = await h.gwDb`SELECT refunded_atoms::text FROM public.billing_charges
          WHERE id = ${task.charge_id}`;
        expect(charge?.refunded_atoms).toBe(String(refunded));
        const events = await h.gwDb<{ id: string }[]>`
          SELECT payload->>'operation_id' AS id FROM public.outbox_events
          WHERE request_id = ${task.request_id} AND kind = 'billing.refunded'
        `;
        expect(events.map(({ id }) => id).sort()).toEqual(manualIds.sort());
        expect(
          await h.clientApi("GET", `/api/v1/billing-accounts/${accountId}/wallet`, customerAccess),
        ).toMatchObject({ status: 200, data: { available_atoms: String(5000 + refunded) } });
      } finally {
        h.videoStates.delete(upstreamId);
      }
    },
  );
}
