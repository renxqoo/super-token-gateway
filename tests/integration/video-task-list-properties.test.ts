import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import { createKey, verifier } from "@gateway/runtime";
import { makeConfig } from "./cluster-and-media-fixture.ts";
import { insertAsyncTaskFixture, seedFixture, withLedgerDb } from "./ledger-fixture.ts";

test("property: video list counts and paginates only tasks visible through the detail endpoint", () =>
  withLedgerDb(async (db, dbUrl) => {
    const { catalog, billingAccount, channelA } = await seedFixture(db);
    const config = makeConfig({ databaseUrl: dbUrl });
    delete config.redisUrl;
    const personal = await catalog.upsertBillingAccount({
      name: "personal video workspace",
      rpm: 10000,
      tpm: 10000000,
      concurrency: 100,
    });
    const memberA = crypto.randomUUID();
    const memberB = crypto.randomUUID();
    await db`INSERT INTO public.enterprise_accounts (billing_account_id) VALUES (${billingAccount.id})`;
    await db`INSERT INTO public.enterprise_members (id, billing_account_id, user_id) VALUES
      (${memberA}, ${billingAccount.id}, ${crypto.randomUUID()}),
      (${memberB}, ${billingAccount.id}, ${crypto.randomUUID()})`;
    const key = async (options: Partial<Parameters<typeof catalog.upsertApiKey>[0]> = {}) => {
      const secret = createKey();
      const record = await catalog.upsertApiKey({
        name: "video visibility",
        billing_account_id: billingAccount.id,
        operations: ["videos"],
        verifier: verifier(secret, config.keyPepper),
        prefix: secret.slice(0, 8),
        ...options,
      });
      return { secret, record };
    };
    const source = await key({ enterprise_member_id: memberA });
    const restricted = await key({
      enterprise_member_id: memberA,
      rotated_from_key_id: source.record.id,
      models: ["allowed"],
    });
    const anotherScope = await key({ enterprise_member_id: memberA });
    const otherMember = await key({ enterprise_member_id: memberB });
    const memberAdmin = await key({ role: "ADMIN", enterprise_member_id: memberA });
    const personalInvoker = await key({ billing_account_id: personal.id });
    const personalAdmin = await key({ role: "ADMIN", billing_account_id: personal.id });
    const personalAlternate = await key({ billing_account_id: personal.id });
    const task = async (owner: typeof source, model: string, order: number) => {
      const item = await insertAsyncTaskFixture(db, {
        id: `vid_${crypto.randomUUID().replaceAll("-", "")}`,
        request_id: crypto.randomUUID(),
        charge_id: null,
        billing_account_id: owner.record.billing_account_id,
        api_key_id: owner.record.id,
        channel_id: channelA.id,
        model,
        operation: "videos",
        upstream_task_id: crypto.randomUUID(),
        status: "SUCCEEDED",
      });
      const createdAt = new Date(Date.UTC(2026, 0, 1) + 1000 * order).toISOString();
      await db`UPDATE public.async_tasks SET created_at = ${createdAt} WHERE id = ${item.id}`;
      return item.id;
    };
    const first = await task(source, "allowed", 1);
    const second = await task(restricted, "allowed", 2);
    const excludedModel = await task(source, "excluded", 3);
    const otherScopeTask = await task(anotherScope, "allowed", 4);
    const otherMemberTask = await task(otherMember, "allowed", 5);
    const personalOwn = await task(personalInvoker, "allowed", 6);
    const personalOther = await task(personalAlternate, "allowed", 7);
    const tasks = [
      first,
      second,
      excludedModel,
      otherScopeTask,
      otherMemberTask,
      personalOwn,
      personalOther,
    ];
    const runtime = createGatewayRuntime({ config, db, wasmExecutor: null });
    try {
      await runtime.start();
      const request = (path: string, caller: typeof source) =>
        runtime.fetchPublic(
          new Request(`http://gateway.test${path}`, {
            headers: { authorization: `Bearer ${caller.secret}` },
          }),
          "127.0.0.1",
        );
      for (const { caller, visible } of [
        { caller: restricted, visible: [second, first] },
        { caller: memberAdmin, visible: [otherScopeTask, excludedModel, second, first] },
        { caller: personalInvoker, visible: [personalOwn] },
        { caller: personalAdmin, visible: [personalOther, personalOwn] },
      ]) {
        for (const id of tasks) {
          const detail = await request(`/v1/videos/${id}`, caller);
          const status = visible.includes(id)
            ? 200
            : id === excludedModel && caller === restricted
              ? 403
              : 404;
          expect(detail.status, await detail.text()).toBe(status);
        }
        for (const limit of [1, 2, 20]) {
          for (const offset of [0, 1, 3, 7]) {
            const list = await request(`/v1/videos?limit=${limit}&offset=${offset}`, caller);
            const wire = await list.text();
            expect(list.status, wire).toBe(200);
            const body = JSON.parse(wire) as { data: Array<{ id: string }>; total: number };
            expect(body.total).toBe(visible.length);
            expect(body.data.map(({ id }) => id)).toEqual(visible.slice(offset, offset + limit));
          }
        }
      }
      await db`UPDATE public.api_keys SET allowed_cidrs = ARRAY['203.0.113.0/24'] WHERE id = ${restricted.record.id}`;
      for (const path of [`/v1/videos/${first}`, "/v1/videos?offset=7"]) {
        const denied = await request(path, restricted);
        expect(denied.status).toBe(403);
        expect(await denied.json()).toMatchObject({ error: { code: "ip_not_allowed" } });
      }
    } finally {
      await runtime.close();
    }
  }));
