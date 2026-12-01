import { getAsyncTaskFixture, insertAsyncTaskFixture } from "./ledger-fixture.ts";
import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import { createAsyncTasksRepository } from "@gateway/ledger";
import {
  createTeamBillingAccount,
  h,
  adminAccess,
  customerAccess,
  videoChannelId,
} from "./console-billing-fixture.ts";

async function submitFundedVideo(name: string, externalRef: string) {
  const accountId = await createTeamBillingAccount(name, externalRef);
  const topup = await h.adminApi(
    "POST",
    `/admin/v1/finance/billing-accounts/${accountId}/topups`,
    adminAccess,
    { external_ref: externalRef, amount_atoms: "10000" },
  );
  expect(topup.status).toBe(200);
  const key = await h.clientApi<{ key: string }>(
    "POST",
    `/api/v1/billing-accounts/${accountId}/api-keys`,
    customerAccess,
    { name: "Video refund fixture", operations: ["videos"] },
  );
  expect(key.status).toBe(201);
  const headers = { authorization: `Bearer ${key.data.key}`, "content-type": "application/json" };
  const submitted = await fetch(`${h.gatewayPublicUrl}/v1/videos`, {
    method: "POST",
    headers,
    body: JSON.stringify({ model: "bill-video", prompt: "clouds" }),
  });
  expect(submitted.status).toBe(200);
  const { gateway_task_id: taskId, task_id: upstreamId } = (await submitted.json()) as {
    gateway_task_id: string;
    task_id: string;
  };
  return { accountId, headers, taskId, upstreamId };
}

export function registerVideoTaskCases() {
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

  test("symptom: a failed video task refund write leaves a committed refund without a receipt", async () => {
    const { accountId, headers, taskId, upstreamId } = await submitFundedVideo(
      "Video Refund Write",
      "video-refund-write",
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
      await h.gwDb`ALTER TABLE public.async_tasks ADD CONSTRAINT fixture_refund_receipt_failure
        CHECK (refund_id IS NULL) NOT VALID`;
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
        await h.gwDb`ALTER TABLE public.async_tasks DROP CONSTRAINT fixture_refund_receipt_failure`;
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
  });

  test.each([
    ["5000", "NOT_APPLICABLE", false],
    ["1000", "MANUAL_REVIEW", false],
    ["1000", "MANUAL_REVIEW", true],
  ] as const)(
    "symptom: a manual refund using the automatic reference leaves the task unresolved or mislabels the receipt (%s, %s, same reason=%p)",
    async (amount, eligibility, sameReason) => {
      const { headers, taskId, upstreamId } = await submitFundedVideo(
        "Manual Video Refund",
        `manual-video-refund-${amount}-${sameReason}`,
      );
      const task = (await getAsyncTaskFixture(h.gwDb, taskId))!;
      expect(task.charge_id).toBeTruthy();
      const manual = await h.adminApi(
        "POST",
        `/admin/v1/finance/charges/${task.charge_id}/refunds`,
        adminAccess,
        {
          external_ref: `auto-refund:async-task:${taskId}`,
          amount_atoms: amount,
          reason: sameReason
            ? "Verified upstream system failure (5001)"
            : "Manual refund before provider polling",
        },
      );
      expect(manual.status).toBe(200);
      h.videoStates.set(upstreamId, { body: { status: "Fail", error_code: 5001 } });
      try {
        const polled = await fetch(`${h.gatewayPublicUrl}/v1/videos/${taskId}`, { headers });
        expect(polled.status).toBe(200);
        expect(await polled.json()).toMatchObject({
          status: "FAILED",
          refund_eligibility: eligibility,
          refund_id: null,
        });
        const [charge] = await h.gwDb`SELECT refunded_atoms::text FROM public.billing_charges
          WHERE id = ${task.charge_id}`;
        expect(charge?.refunded_atoms).toBe(amount);
      } finally {
        h.videoStates.delete(upstreamId);
      }
    },
  );

  test("symptom: the task sweeper expires a video refreshed by a concurrent provider poll", async () => {
    const accountId = await createTeamBillingAccount("Video Task Liveness", "video-task-liveness");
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
          status: "PROCESSING",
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
        status: "PROCESSING",
        result_json: { status: "Processing" },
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
      status: "PROCESSING",
    });
    expect(await getAsyncTaskFixture(h.gwDb, stale!.id)).toMatchObject({
      status: "FAILED",
      failure_category: "TIMEOUT",
    });
  });

  test.each(["application/json", "application/vnd.fixture+json"])(
    "symptom: %s video replies lose large task IDs or fail registration",
    async (contentType) => {
      const suffix = contentType === "application/json" ? "json" : "vendor-json";
      const accountId = await createTeamBillingAccount(
        "Exact Video Identifier",
        `exact-video-id-${suffix}`,
      );
      const topup = await h.adminApi(
        "POST",
        `/admin/v1/finance/billing-accounts/${accountId}/topups`,
        adminAccess,
        { external_ref: `exact-video-id-${suffix}`, amount_atoms: "10000" },
      );
      expect(topup.status).toBe(200);
      const key = await h.clientApi<{ key: string }>(
        "POST",
        `/api/v1/billing-accounts/${accountId}/api-keys`,
        customerAccess,
        { name: "Exact video identifier fixture", operations: ["videos"] },
      );
      expect(key.status).toBe(201);
      const headers = {
        authorization: `Bearer ${key.data.key}`,
        "content-type": "application/json",
      };
      h.setNextVideoCreateBody('{"task_id":9007199254740993}', contentType);
      const submitted = await fetch(`${h.gatewayPublicUrl}/v1/videos`, {
        method: "POST",
        headers,
        body: JSON.stringify({ model: "bill-video", prompt: "clouds" }),
      });
      expect(submitted.status).toBe(200);
      const wire = await submitted.text();
      expect(wire).toContain('"task_id":9007199254740993');
      const { gateway_task_id: taskId } = JSON.parse(wire) as { gateway_task_id: string };
      h.videoStates.set("9007199254740993", { body: { status: "Success", file_id: "exact-file" } });
      try {
        const polled = await fetch(`${h.gatewayPublicUrl}/v1/videos/${taskId}`, { headers });
        expect(polled.status).toBe(200);
        expect(await polled.json()).toMatchObject({
          upstream_task_id: "9007199254740993",
          status: "SUCCEEDED",
          result: { file_id: "exact-file" },
        });
      } finally {
        h.videoStates.delete("9007199254740993");
      }
    },
  );

  test.each([
    [false, false],
    [true, false],
    [true, true],
  ] as const)(
    "symptom: a video response without a task ID settles or reports a usage error (metered=%p, conflicting usage=%p)",
    async (metered, conflictingUsage) => {
      const { headers } = await submitFundedVideo(
        "Missing Video ID",
        `video-missing-id-${metered}-${conflictingUsage}`,
      );
      const model = metered ? `bill-video-metered-${conflictingUsage}` : "bill-video";
      if (metered) {
        const [tariff] = h.gateway.snapshot.get().routesByModel.get("bill-gpt")!;
        expect(
          (
            await h.gatewayInternalApi("PUT", "/internal/v1/models", {
              name: model,
              operations: ["videos"],
              max_output_tokens: 1,
            })
          ).status,
        ).toBe(200);
        expect(
          (
            await h.gatewayInternalApi("PUT", "/internal/v1/routes", {
              model_name: model,
              channel_id: videoChannelId,
              upstream_model: "MiniMax-H3",
              operations: ["videos"],
              billing_price_id: tariff!.billing_price_id,
              cost_version_id: tariff!.cost_version_id,
            })
          ).status,
        ).toBe(200);
      }
      h.setNextVideoCreateBody(
        JSON.stringify({
          status: "Processing",
          ...(conflictingUsage ? { usage: { prompt_tokens: 4, input_tokens: 5 } } : {}),
        }),
      );
      const response = await fetch(`${h.gatewayPublicUrl}/v1/videos`, {
        method: "POST",
        headers,
        body: JSON.stringify({ model, prompt: "clouds" }),
      });
      expect(response.status).toBe(502);
      const body = (await response.json()) as { error: { code: string; request_id: string } };
      expect(body.error.code).toBe("invalid_upstream_task");
      const requestId = body.error.request_id;
      const [hold] = await h.gwDb`SELECT state,
        (SELECT count(*)::int FROM public.billing_charges WHERE request_id = ${requestId}) AS charges,
        (SELECT count(*)::int FROM public.async_tasks WHERE request_id = ${requestId}) AS tasks,
        (SELECT count(*)::int FROM public.async_task_admissions WHERE request_id = ${requestId}) AS admissions
        FROM public.billing_holds WHERE request_id = ${requestId}`;
      expect(hold).toEqual({ state: "UNKNOWN", charges: 0, tasks: 0, admissions: 1 });
    },
  );

  test("symptom: failed video task registration leaves a committed charge without a task", async () => {
    const accountId = await createTeamBillingAccount("Video Task Write", "video-task-write");
    const topup = await h.adminApi(
      "POST",
      `/admin/v1/finance/billing-accounts/${accountId}/topups`,
      adminAccess,
      { external_ref: "video-task-write", amount_atoms: "20000" },
    );
    expect(topup.status).toBe(200);
    const key = await h.clientApi<{ key: string }>(
      "POST",
      `/api/v1/billing-accounts/${accountId}/api-keys`,
      customerAccess,
      { name: "Video task write fixture", operations: ["videos"] },
    );
    expect(key.status).toBe(201);
    const submit = () =>
      fetch(`${h.gatewayPublicUrl}/v1/videos`, {
        method: "POST",
        headers: { authorization: `Bearer ${key.data.key}`, "content-type": "application/json" },
        body: JSON.stringify({ model: "bill-video", prompt: "clouds" }),
      });

    const control = await submit();
    expect(control.status).toBe(200);
    const { gateway_task_id: taskId } = (await control.json()) as { gateway_task_id: string };
    const [stored] = await h.gwDb`SELECT t.id, c.request_id::text, c.customer_atoms::text
      FROM public.async_tasks AS t JOIN public.billing_charges AS c ON c.id = t.charge_id
      WHERE t.id = ${taskId}`;
    expect(stored).toMatchObject({ id: taskId, customer_atoms: "5000" });

    await h.gwDb`ALTER TABLE public.async_tasks ADD CONSTRAINT fixture_task_write_failure
      CHECK (false) NOT VALID`;
    try {
      const failed = await submit();
      const body = (await failed.json()) as { error: { code: string; request_id: string } };
      const id = body.error.request_id;
      const [state] = await h.gwDb`SELECT state,
        EXISTS (SELECT 1 FROM public.billing_charges WHERE request_id = ${id}) AS charged,
        EXISTS (SELECT 1 FROM public.async_tasks WHERE request_id = ${id}) AS registered,
        EXISTS (SELECT 1 FROM public.outbox_events WHERE request_id = ${id} AND kind = 'billing.settled') AS published,
        EXISTS (SELECT 1 FROM public.async_task_admissions WHERE request_id = ${id}) AS admitted
        FROM public.billing_holds WHERE request_id = ${id}`;
      expect(state).toEqual({
        state: "UNKNOWN",
        charged: false,
        registered: false,
        published: false,
        admitted: true,
      });
      expect(failed.status).toBe(503);
      expect(body.error.code).toBe("ledger_commit_failed");
    } finally {
      await h.gwDb`ALTER TABLE public.async_tasks DROP CONSTRAINT fixture_task_write_failure`;
    }
  });

  test("an uncertain video creation holds its admission slot for two hours under a 30-minute submission budget", async () => {
    const accountId = await createTeamBillingAccount("Uncertain Video", "uncertain-video");
    const topup = await h.adminApi(
      "POST",
      `/admin/v1/finance/billing-accounts/${accountId}/topups`,
      adminAccess,
      { external_ref: "uncertain-video", amount_atoms: "20000" },
    );
    expect(topup.status).toBe(200);
    const key = await h.clientApi<{ key: string }>(
      "POST",
      `/api/v1/billing-accounts/${accountId}/api-keys`,
      customerAccess,
      { name: "Video slot fixture", operations: ["videos"] },
    );
    expect(key.status).toBe(201);
    const gateway = createGatewayRuntime({
      config: {
        ...h.gatewayConfig,
        maxActiveAsyncTasksPerBillingAccount: 1,
        attemptTimeoutMs: 1_800_000,
        firstByteTimeoutMs: 1_800_000,
      },
      db: h.gwDb,
      wasmExecutor: null,
    });
    const submit = () =>
      gateway.fetchPublic(
        new Request("http://fixture.test/v1/videos", {
          method: "POST",
          headers: { authorization: `Bearer ${key.data.key}`, "content-type": "application/json" },
          body: JSON.stringify({ model: "bill-video", prompt: "clouds" }),
        }),
      );
    try {
      await gateway.start();
      h.setVideoCreateStatus(503);
      const ambiguous = await submit();
      expect(ambiguous.status).toBe(502);
      const receipt = (await ambiguous.json()) as { error: { request_id: string } };
      const [hold] =
        await h.gwDb`SELECT state FROM public.billing_holds WHERE request_id = ${receipt.error.request_id}`;
      expect(hold?.state).toBe("UNKNOWN");
      const [admission] = await h.gwDb`
        SELECT extract(epoch FROM expires_at - statement_timestamp())::int AS seconds_left
        FROM public.async_task_admissions WHERE request_id = ${receipt.error.request_id}
      `;
      expect(admission?.seconds_left).toBeGreaterThanOrEqual(7140);
      expect(admission?.seconds_left).toBeLessThanOrEqual(7200);

      h.setVideoCreateStatus(200);
      const denied = await submit();
      expect(denied.status).toBe(429);
      expect(await denied.json()).toMatchObject({ error: { code: "rate_limit_async_tasks" } });
    } finally {
      h.setVideoCreateStatus(200);
      await gateway.close();
    }
  });

  test("symptom: a disconnected video status caller retains its permit until the shared provider poll ends", async () => {
    const { headers, taskId, upstreamId } = await submitFundedVideo(
      "Poll disconnect",
      "poll-disconnect",
    );
    const config = h.gatewayConfig;
    const gateway = createGatewayRuntime({ config, db: h.gwDb, wasmExecutor: null });
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const client = new AbortController();
    const body = { status: "Success", file_id: "video-after-disconnect" };
    h.videoStates.set(upstreamId, {
      body,
      respond() {
        const stream = new ReadableStream<Uint8Array>({
          async start(source) {
            started.resolve();
            await finish.promise;
            source.enqueue(new TextEncoder().encode(JSON.stringify(body)));
            source.close();
          },
        });
        return new Response(stream);
      },
    });
    const status = (signal?: AbortSignal) =>
      gateway.fetchPublic(
        new Request(`http://fixture.test/v1/videos/${taskId}`, { headers, signal: signal ?? null }),
      );
    let first: Promise<Response> | undefined;
    try {
      await gateway.start();
      first = Promise.resolve(status(client.signal));
      await Promise.race([
        started.promise,
        first.then(() => {
          throw new Error("Status request ended before dispatch");
        }),
      ]);
      client.abort();
      const disconnected = await Promise.race([first, Bun.sleep(1000).then(() => undefined)]);
      expect(disconnected?.status).toBe(499);
      const reconnect = status();
      finish.resolve();
      expect(await (await reconnect).json()).toMatchObject({ status: "SUCCEEDED" });
    } finally {
      finish.resolve();
      await first;
      h.videoStates.delete(upstreamId);
      await gateway.close();
    }
  });

  test("a failed video poll preserves the task and charge until a later successful poll confirms the refund", async () => {
    const accountId = await createTeamBillingAccount("Video Poll Recovery", "video-poll-recovery");
    const topup = await h.adminApi(
      "POST",
      `/admin/v1/finance/billing-accounts/${accountId}/topups`,
      adminAccess,
      { external_ref: "video-poll-recovery", amount_atoms: "10000" },
    );
    expect(topup.status).toBe(200);
    const key = await h.clientApi<{ key: string }>(
      "POST",
      `/api/v1/billing-accounts/${accountId}/api-keys`,
      customerAccess,
      { name: "Video poll recovery", operations: ["videos"] },
    );
    expect(key.status).toBe(201);
    const headers = { authorization: `Bearer ${key.data.key}`, "content-type": "application/json" };
    const submitted = await fetch(`${h.gatewayPublicUrl}/v1/videos`, {
      method: "POST",
      headers,
      body: JSON.stringify({ model: "bill-video", prompt: "clouds" }),
    });
    expect(submitted.status).toBe(200);
    const { gateway_task_id: taskId, task_id: upstreamId } = (await submitted.json()) as {
      gateway_task_id: string;
      task_id: string;
    };
    const original = await getAsyncTaskFixture(h.gwDb, taskId);
    expect(original).toMatchObject({ refund_eligibility: "PENDING", refund_id: null });
    const wallet = () =>
      h.clientApi<{ available_atoms: string }>(
        "GET",
        `/api/v1/billing-accounts/${accountId}/wallet`,
        customerAccess,
      );
    expect((await wallet()).data.available_atoms).toBe("5000");

    const poll = () => fetch(`${h.gatewayPublicUrl}/v1/videos/${taskId}`, { headers });
    const providerBody = { status: "Fail", error_code: 5001 };
    h.videoStates.set(upstreamId, { body: providerBody, httpStatus: 503 });
    try {
      const unavailable = await poll();
      expect(unavailable.status).toBe(502);
      expect(await unavailable.json()).toMatchObject({ error: { code: "upstream_poll_failed" } });
      expect(await getAsyncTaskFixture(h.gwDb, taskId)).toMatchObject({
        status: original!.status,
        refund_eligibility: "PENDING",
        refund_id: null,
      });
      expect((await wallet()).data.available_atoms).toBe("5000");

      h.videoStates.set(upstreamId, { body: providerBody });
      const recovered = await poll();
      expect(recovered.status).toBe(200);
      expect(await recovered.json()).toMatchObject({
        status: "FAILED",
        failure_category: "UPSTREAM_SYSTEM",
        refund_eligibility: "AUTO_REFUNDED",
      });
      expect((await wallet()).data.available_atoms).toBe("10000");
    } finally {
      h.videoStates.delete(upstreamId);
    }
  });

  test.each([
    {
      name: "an oversized body",
      respond: () => new Response(JSON.stringify({ padding: "x".repeat(3 * 1024 * 1024) })),
    },
    {
      name: "a lost connection",
      respond: () => {
        let sent = false;
        return new Response(
          new ReadableStream({
            pull(controller) {
              if (sent) controller.error(new Error("connection lost"));
              else controller.enqueue(new TextEncoder().encode('{"status":'));
              sent = true;
            },
          }),
        );
      },
    },
  ])(
    "symptom: a video poll blames the client or the gateway for $name from the provider",
    async ({ name, respond }) => {
      const slug = `video-poll-${name.replaceAll(" ", "-").toLowerCase()}`;
      const { headers, taskId, upstreamId } = await submitFundedVideo(slug, slug);
      const original = await getAsyncTaskFixture(h.gwDb, taskId);
      const poll = () => fetch(`${h.gatewayPublicUrl}/v1/videos/${taskId}`, { headers });
      const body = { status: "Processing", task_id: upstreamId };
      h.videoStates.set(upstreamId, { body, respond });
      try {
        const failed = await poll();
        expect(await failed.json()).toMatchObject({ error: { code: "upstream_poll_failed" } });
        expect(failed.status).toBe(502);
        expect(await getAsyncTaskFixture(h.gwDb, taskId)).toMatchObject({
          status: original!.status,
          refund_eligibility: "PENDING",
          refund_id: null,
        });

        h.videoStates.set(upstreamId, { body });
        const recovered = await poll();
        expect(recovered.status).toBe(200);
        expect(await recovered.json()).toMatchObject({ status: "PROCESSING" });
      } finally {
        h.videoStates.delete(upstreamId);
      }
    },
  );

  test("video tasks stay private to the issuing Key and accessible after rotation", async () => {
    const accountId = await createTeamBillingAccount("Video Task Access", "video-task-access");
    const keysPath = `/api/v1/billing-accounts/${accountId}/api-keys`;
    const topup = await h.adminApi(
      "POST",
      `/admin/v1/finance/billing-accounts/${accountId}/topups`,
      adminAccess,
      { external_ref: "video-task-access", amount_atoms: "10000" },
    );
    expect(topup.status).toBe(200);
    async function newKey(name: string, role: "ADMIN" | "INVOKER" = "INVOKER") {
      const result = await h.clientApi<{ id: string; key: string }>(
        "POST",
        keysPath,
        customerAccess,
        { name, role, operations: ["videos"] },
      );
      expect(result.status).toBe(201);
      return result.data;
    }
    const owner = await newKey("Creator");
    const sibling = await newKey("Other application");
    const admin = await newKey("Account administrator", "ADMIN");
    const submitted = await fetch(`${h.gatewayPublicUrl}/v1/videos`, {
      method: "POST",
      headers: { authorization: `Bearer ${owner.key}`, "content-type": "application/json" },
      body: JSON.stringify({ model: "bill-video", prompt: "clouds" }),
    });
    expect(submitted.status).toBe(200);
    const { gateway_task_id: taskId } = (await submitted.json()) as { gateway_task_id: string };
    expect(taskId).toMatch(/^vid_/);
    const tasksPath = `${h.gatewayPublicUrl}/v1/videos/${taskId}`;
    async function requestTask(key: string, cancel = false) {
      const response = await fetch(tasksPath + (cancel ? "/cancel" : ""), {
        method: cancel ? "POST" : "GET",
        headers: { authorization: `Bearer ${key}` },
      });
      await response.body?.cancel();
      return response.status;
    }
    expect(await requestTask(sibling.key)).toBe(404);
    expect(await requestTask(sibling.key, true)).toBe(404);
    expect(await requestTask(admin.key)).toBe(200);

    const rotated = await h.clientApi<{ key: string }>(
      "POST",
      `${keysPath}/${owner.id}/rotate`,
      customerAccess,
    );
    expect(rotated.status).toBe(201);
    expect(await requestTask(owner.key)).toBe(401);
    expect(await requestTask(rotated.data.key)).toBe(200);
    expect(await requestTask(rotated.data.key, true)).toBe(200);
  });

  test("symptom: a stale Gateway can read or cancel video tasks after a Key policy is tightened", async () => {
    const accountId = await createTeamBillingAccount("Video Task Policies", "video-task-policies");
    const keysPath = `/api/v1/billing-accounts/${accountId}/api-keys`;
    const cases = [
      { policy: { models: ["different-model"] }, method: "GET", error: "model_not_allowed" },
      { policy: { operations: ["chat"] }, method: "GET", error: "operation_not_allowed" },
      { policy: { allowed_cidrs: ["192.0.2.0/24"] }, method: "POST", error: "ip_not_allowed" },
    ];
    const requests = await Promise.all(
      cases.map(async ({ policy, method, error }) => {
        const key = await h.clientApi<{ id: string; key: string }>(
          "POST",
          keysPath,
          customerAccess,
          {
            name: error,
          },
        );
        expect(key.status).toBe(201);
        const taskId = `vid_${key.data.id}`;
        await insertAsyncTaskFixture(h.gwDb, {
          id: taskId,
          request_id: crypto.randomUUID(),
          charge_id: null,
          billing_account_id: accountId,
          api_key_id: key.data.id,
          channel_id: videoChannelId,
          model: "bill-video",
          operation: "videos",
          upstream_task_id: taskId,
          status: method === "POST" ? "QUEUED" : "SUCCEEDED",
        });
        return { policy, method, error, key: key.data, taskId };
      }),
    );
    const replica = createGatewayRuntime({
      config: { ...h.gatewayConfig, snapshotPollMs: 0 },
      db: h.gwDb,
      wasmExecutor: null,
    });
    try {
      await replica.start();
      const epoch = replica.snapshot.get().epoch;
      for (const { key, policy } of requests) {
        const updated = await h.clientApi("PATCH", `${keysPath}/${key.id}`, customerAccess, policy);
        expect(updated.status).toBe(200);
      }
      expect(replica.snapshot.get().epoch).toBe(epoch);
      const results = [];
      for (const { key, taskId, method } of requests) {
        const suffix = method === "POST" ? "/cancel" : "";
        const response = await replica.fetchPublic(
          new Request(`http://test/v1/videos/${taskId}${suffix}`, {
            method,
            headers: { authorization: `Bearer ${key.key}` },
          }),
          { getPeerAddress: () => "127.0.0.1" },
        );
        results.push({ status: response.status, body: await response.json() });
      }
      expect(results).toMatchObject(
        requests.map(({ error }) => ({ status: 403, body: { error: { code: error } } })),
      );
      expect(await getAsyncTaskFixture(h.gwDb, requests[2]!.taskId)).toMatchObject({
        status: "QUEUED",
        user_cancelled: false,
      });
    } finally {
      await replica.close();
    }
  });
}
