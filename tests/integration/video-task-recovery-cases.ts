import { expect, test } from "bun:test";
import { createAsyncTasksRepository } from "@gateway/ledger";
import { getAsyncTaskFixture, insertAsyncTaskFixture } from "./ledger-fixture.ts";
import {
  createTeamBillingAccount,
  h,
  customerAccess,
  videoChannelId,
  submitFundedVideo,
} from "./console-billing-fixture.ts";

export function registerVideoRecoveryCases() {
  test.each([true, false])(
    "video cancellation and an in-flight refundable poll settle once (cancel first=%s)",
    async (cancelFirst) => {
      const { accountId, headers, taskId, upstreamId } = await submitFundedVideo(
        "Concurrent video",
        `concurrent-video-${cancelFirst}`,
      );
      const task = (await getAsyncTaskFixture(h.gwDb, taskId))!;
      const url = `${h.gatewayPublicUrl}/v1/videos/${taskId}`;
      const started = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const body = { status: "Fail", error_code: 5001 };
      h.videoStates.set(upstreamId, {
        body,
        respond: () =>
          new Response(
            new ReadableStream({
              async start(source) {
                started.resolve();
                await release.promise;
                source.enqueue(new TextEncoder().encode(JSON.stringify(body)));
                source.close();
              },
            }),
            { headers: { "content-type": "application/json" } },
          ),
      });
      const poll = fetch(url, { headers });
      const cancel = () => fetch(url + "/cancel", { method: "POST", headers });
      try {
        await Promise.race([
          started.promise,
          poll.then(() => {
            throw new Error("Poll ended before reaching the upstream");
          }),
        ]);
        if (cancelFirst) {
          expect((await cancel()).status).toBe(200);
        }
        release.resolve();
        expect((await poll).status).toBe(200);
        if (!cancelFirst) expect((await cancel()).status).toBe(200);
        for (let i = 0; i < 2; i++) {
          expect(await (await fetch(url, { headers })).json()).toMatchObject({
            status: cancelFirst ? "CANCELLED" : "FAILED",
            user_cancelled: cancelFirst,
            refund_eligibility: cancelFirst ? "DENIED_USER_CANCELLED" : "AUTO_REFUNDED",
          });
        }
        const current = (await getAsyncTaskFixture(h.gwDb, taskId))!;
        const refunds = await h.gwDb`SELECT billing_account_id, payload->>'operation_id' AS id
        FROM public.outbox_events WHERE request_id=${task.request_id} AND kind='billing.refunded'`;
        expect(refunds).toEqual(
          cancelFirst ? [] : [{ billing_account_id: accountId, id: current.refund_id }],
        );
        const wallet = await h.clientApi(
          "GET",
          `/api/v1/billing-accounts/${accountId}/wallet`,
          customerAccess,
        );
        expect(wallet.data.available_atoms).toBe(cancelFirst ? "5000" : "10000");
      } finally {
        release.resolve();
        await poll;
        h.videoStates.delete(upstreamId);
      }
    },
  );

  test.each([
    ["async_tasks", "refund_id IS NULL"],
    ["outbox_events", "kind <> 'billing.refunded'"],
  ] as const)(
    "symptom: a failed video refund write to %s leaves partially committed effects",
    async (table, reject) => {
      const { accountId, headers, taskId, upstreamId } = await submitFundedVideo(
        "Video Refund Write",
        "video-refund-write-" + table.replaceAll("_", "-"),
      );
      const task = (await getAsyncTaskFixture(h.gwDb, taskId))!;
      const poll = () => fetch(`${h.gatewayPublicUrl}/v1/videos/${taskId}`, { headers });
      const wallet = () =>
        h.clientApi<{ available_atoms: string }>(
          "GET",
          `/api/v1/billing-accounts/${accountId}/wallet`,
          customerAccess,
        );
      const refundEvents = () => h.gwDb`
      SELECT payload->>'operation_id' AS id FROM public.outbox_events
      WHERE request_id = ${task.request_id} AND kind = 'billing.refunded'
    `;
      expect((await wallet()).data.available_atoms).toBe("5000");
      h.videoStates.set(upstreamId, { body: { status: "Fail", error_code: 5001 } });
      try {
        await h.gwDb.unsafe(
          `ALTER TABLE public.${table} ADD CONSTRAINT fixture_refund_receipt_failure CHECK (${reject}) NOT VALID`,
        );
        try {
          const response = await poll();
          const error = await response.json();
          expect(await refundEvents()).toEqual([]);
          expect(response.status).toBe(503);
          expect(error).toMatchObject({ error: { code: "ledger_commit_failed" } });
          expect(await getAsyncTaskFixture(h.gwDb, taskId)).toMatchObject({
            status: task.status,
            refund_eligibility: "PENDING",
            refund_id: null,
          });
          expect((await wallet()).data.available_atoms).toBe("5000");
        } finally {
          await h.gwDb.unsafe(
            `ALTER TABLE public.${table} DROP CONSTRAINT fixture_refund_receipt_failure`,
          );
        }
        const recovered = await poll();
        expect(recovered.status).toBe(200);
        const body = (await recovered.json()) as { refund_id: string };
        expect(body).toMatchObject({ status: "FAILED", refund_eligibility: "AUTO_REFUNDED" });
        expect(body.refund_id).toBeTruthy();
        const repeated = await poll();
        expect(repeated.status).toBe(200);
        expect(await repeated.json()).toMatchObject({ refund_id: body.refund_id });
        expect(await refundEvents()).toEqual([{ id: body.refund_id }]);
        expect((await wallet()).data.available_atoms).toBe("10000");
      } finally {
        h.videoStates.delete(upstreamId);
      }
    },
  );

  test.each([
    ["QUEUED", "QUEUED"],
    ["QUEUED", "PROCESSING"],
    ["PROCESSING", "PROCESSING"],
    ["PROCESSING", "SUCCEEDED"],
  ] as const)(
    "symptom: the task sweeper expires a %s video concurrently refreshed to %s",
    async (initial, next) => {
      const accountId = await createTeamBillingAccount(
        "Video Task Liveness",
        `video-liveness-${initial.toLowerCase()}-${next.toLowerCase()}`,
      );
      const key = await h.clientApi<{ id: string }>(
        "POST",
        `/api/v1/billing-accounts/${accountId}/api-keys`,
        customerAccess,
        { name: "Video task liveness fixture", operations: ["videos"] },
      );
      expect(key.status).toBe(201);
      const [refreshed, stale] = await Promise.all(
        ["refreshed", "stale"].map((name) =>
          insertAsyncTaskFixture(h.gwDb, {
            id: `vid_${crypto.randomUUID()}`,
            request_id: crypto.randomUUID(),
            charge_id: null,
            billing_account_id: accountId,
            api_key_id: key.data.id,
            channel_id: videoChannelId,
            model: "bill-video",
            operation: "videos",
            upstream_task_id: name,
            status: initial,
          }),
        ),
      );
      await h.gwDb`UPDATE public.async_tasks SET updated_at = now() - interval '3 hours'
      WHERE id IN (${refreshed!.id}, ${stale!.id})`;
      const wrote = Promise.withResolvers<number>();
      const release = Promise.withResolvers<void>();
      const refresh = h.gwDb.begin(async (tx) => {
        await createAsyncTasksRepository(tx).updateFromPoll({
          id: refreshed!.id,
          status: next,
          result_json: { status: next },
        });
        const [session] = await tx`SELECT pg_backend_pid() AS pid`;
        wrote.resolve(Number(session!.pid));
        await release.promise;
      });
      void refresh.catch(wrote.reject);
      const repository = createAsyncTasksRepository(h.gwDb);
      let cleanup: Promise<number> | undefined;
      let waiting = false;
      try {
        const pid = await wrote.promise;
        cleanup = repository.expireStaleTasks(2 * 3_600_000);
        const deadline = performance.now() + 2_000;
        while (!waiting && performance.now() < deadline) {
          const [lock] = await h.gwDb`SELECT EXISTS (
          SELECT 1 FROM pg_stat_activity WHERE datname = current_database()
            AND ${pid} = ANY(pg_blocking_pids(pid))
        ) AS waiting`;
          waiting = lock?.waiting === true;
          if (!waiting) await Bun.sleep(5);
        }
      } finally {
        release.resolve();
        await refresh;
      }
      const expired = await cleanup;
      expect(waiting).toBe(true);
      expect(expired).toBe(1);
      expect(await getAsyncTaskFixture(h.gwDb, refreshed!.id)).toMatchObject({
        status: next,
      });
      expect(await getAsyncTaskFixture(h.gwDb, stale!.id)).toMatchObject({
        status: "FAILED",
        failure_category: "TIMEOUT",
      });
    },
  );
}
