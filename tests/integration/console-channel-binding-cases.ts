import { builtinAdapterVersionId } from "../fixtures/provider-adapters.ts";
import { expect, test } from "bun:test";
import { builtinProviderRevisionId, getBuiltinProvider } from "@gateway/plugin-engine";
import { createPluginReleaseRepository } from "@gateway/ledger";
import { accountId, adminAccess, h } from "./console-sync-fixture.ts";

export function registerChannelBindingCases() {
  test("an ordinary channel edit uses the current binding after another node published a version", async () => {
    const id = crypto.randomUUID();
    const previous = builtinAdapterVersionId("openai");
    const current = builtinAdapterVersionId("anthropic");
    const channel = {
      id,
      account_id: accountId,
      name: "Concurrent published adapter",
      base_url: h.mockUrl,
      api_key: "fixture-adapter-key",
    };
    expect(
      await h.gatewayInternalApi("PUT", "/internal/v1/channels", {
        ...channel,
        adapter_version_id: previous,
      }),
    ).toMatchObject({ status: 200 });
    const release = createPluginReleaseRepository(h.gwDb);
    await release.publish({
      id: crypto.randomUUID(),
      actor: "catalog-fixture",
      expected_epoch: await h.gateway.catalog.getEpoch(),
      request_digest: "c".repeat(64),
      rollback_of: null,
      changes: [
        {
          before: { channel_id: id, adapter_version_id: previous },
          after: { channel_id: id, adapter_version_id: current },
        },
      ],
    });
    expect(h.gateway.snapshot.get().channels.get(id)?.adapter_version_id).toBe(previous);
    expect(
      await h.gatewayInternalApi("PUT", "/internal/v1/channels", {
        ...channel,
        name: "Edited after an independent publish",
      }),
    ).toMatchObject({
      status: 200,
      data: { name: "Edited after an independent publish", adapter_version_id: current },
    });
  });

  test("a retired adapter version cannot create or change a channel on retry", async () => {
    const oldProvider = "3a663e13-dc03-5610-84cf-f3183e22f0c3";
    const replacement = builtinProviderRevisionId(getBuiltinProvider("deepseek")!.digest);
    const base = {
      id: crypto.randomUUID(),
      account_id: accountId,
      name: "retired-provider-pin",
      base_url: h.mockUrl,
      api_key: "fixture-key",
      adapter_version_id: oldProvider,
    };
    const write = (body: typeof base & { source_revision?: number }) =>
      h.gatewayInternalApi("PUT", "/internal/v1/channels", body);
    for (const exists of [false, true]) {
      const refused = await write(base);
      expect(refused.status).toBe(400);
      expect(refused.data.error).toMatchObject({ code: "unknown_provider" });
      expect(h.gateway.snapshot.get().channels.get(base.id)?.adapter_version_id).toBe(
        exists ? replacement : undefined,
      );
      const retried = await write({ ...base, source_revision: 2 });
      expect(retried).toMatchObject({ status: 400, data: { error: { code: "unknown_provider" } } });
      if (!exists)
        expect((await write({ ...base, adapter_version_id: replacement })).status).toBe(200);
    }
    const pinned = await write({ ...base, adapter_version_id: replacement });
    expect(pinned.status).toBe(200);
    expect(pinned.data.adapter_version_id).toBe(replacement);
  });

  test("a pending channel uses exactly the adapter version chosen for its first Gateway sync", async () => {
    const replacement = builtinProviderRevisionId(getBuiltinProvider("deepseek")!.digest);
    const id = crypto.randomUUID();
    await h.conDb`
      INSERT INTO public.channels (id, account_id, name, base_url, adapter_version_id,
        secret_sync_pending, sync_status)
      VALUES (${id}, ${accountId}, 'pending-provider-upgrade', ${h.mockUrl},
        ${replacement}, true, 'PENDING')
    `;
    const patched = await h.adminApi<{ adapterVersionId: string; syncedRevision: number }>(
      "PATCH",
      "/admin/v1/channels/" + id,
      adminAccess,
      { api_key: "fixture-key" },
    );
    expect(patched.status, JSON.stringify(patched.data)).toBe(200);
    expect(patched.data).toMatchObject({
      adapterVersionId: replacement,
      syncedRevision: 2,
      syncStatus: "SYNCED",
    });
  });

  test.each([
    "unavailable readback",
    "lost publish response",
    "lost rollback response",
    "local projection failure",
  ] as const)("symptom: %s leaves committed channel bindings stale in Console", async (failure) => {
    const installed = await h.adminApi<{ id: string }>(
      "POST",
      "/admin/v1/plugins/builtins/minimax/install",
      adminAccess,
      {},
    );
    expect(installed.status).toBe(200);
    const ids: string[] = [];
    for (let i = 0; i < 2; i++) {
      const created = await h.adminApi<{ id: string }>("POST", "/admin/v1/channels", adminAccess, {
        account_id: accountId,
        name: `binding-recovery-${failure}-${i}`,
        adapter_version_id: builtinAdapterVersionId("openai"),
        base_url: h.mockUrl,
        api_key: "sk-binding-recovery",
      });
      expect(created.status).toBe(201);
      ids.push(created.data.id);
    }

    const consoleBindings = () => h.conDb<{ adapter_version_id: string }[]>`
        SELECT adapter_version_id::text FROM public.channels WHERE id = ANY(${ids}::uuid[]) ORDER BY id
      `;
    const original = await consoleBindings();
    expect(original).toHaveLength(2);
    expect(original.every((channel) => channel.adapter_version_id !== installed.data.id)).toBe(
      true,
    );
    const bindings = ids.map(() => ({ adapter_version_id: installed.data.id }));
    const timeout = () =>
      Response.json(
        { error: { code: "upstream_request_timeout", message: "fixture timeout" } },
        { status: 504 },
      );
    const releaseId = crypto.randomUUID();
    const publish = () =>
      h.adminApi("POST", "/admin/v1/plugin-releases", adminAccess, {
        id: releaseId,
        expected_epoch: h.gateway.snapshot.get().epoch,
        targets: ids.map((id) => ({ channel_id: id, adapter_version_id: installed.data.id })),
      });
    const rollbackPath = `/internal/v1/plugin-releases/${releaseId}/rollback`;
    h.setGatewayInterceptor(async (url, init, forward) => {
      const path = new URL(url).pathname;
      if (init?.method === "GET" && path === "/internal/v1/channels") return timeout();
      const upstream = await forward();
      if (
        init?.method === "POST" &&
        upstream.ok &&
        ((failure === "lost publish response" && path === "/internal/v1/plugin-releases") ||
          (failure === "lost rollback response" && path === rollbackPath))
      ) {
        await upstream.body?.cancel();
        return timeout();
      }
      return upstream;
    });
    const removeFixtureTrigger = async () => {
      await h.conDb`DROP TRIGGER IF EXISTS reject_binding_projection ON public.channels`;
      await h.conDb`DROP FUNCTION IF EXISTS public.reject_binding_projection()`;
    };
    try {
      if (failure === "local projection failure") {
        await h.conDb`CREATE FUNCTION public.reject_binding_projection() RETURNS trigger
            LANGUAGE plpgsql AS $$
            BEGIN
              RAISE EXCEPTION 'fixture rejected channel binding projection';
            END
            $$`;
        await h.conDb`CREATE TRIGGER reject_binding_projection
            BEFORE UPDATE OF provider_binding_revision ON public.channels
            FOR EACH ROW WHEN (NEW.name LIKE 'binding-recovery-local projection failure-%')
            EXECUTE FUNCTION public.reject_binding_projection()`;
      }
      const published = await publish();
      const remoteBindings = async () => [
        ...(await h.gwDb<{ adapter_version_id: string }[]>`
          SELECT adapter_version_id::text FROM public.channels WHERE id = ANY(${ids}::uuid[]) ORDER BY id
        `),
      ];
      expect(await remoteBindings()).toEqual(bindings);
      expect(published.status).toBe(failure === "lost publish response" ? 504 : 200);
      if (failure === "lost rollback response") {
        expect([...(await consoleBindings())]).toEqual(bindings);
        const rolledBack = await h.adminApi(
          "POST",
          `/admin/v1/plugin-releases/${releaseId}/rollback`,
          adminAccess,
          { id: crypto.randomUUID(), expected_epoch: h.gateway.snapshot.get().epoch },
        );
        expect(rolledBack.status).toBe(504);
        expect(await remoteBindings()).toEqual([...original]);
        expect([...(await consoleBindings())]).toEqual(bindings);
        expect(await h.consoleRuntime.pullOutboxOnce()).toMatchObject({ acked: true });
        expect([...(await consoleBindings())]).toEqual([...original]);
      } else {
        if (failure !== "unavailable readback") {
          expect([...(await consoleBindings())]).toEqual([...original]);
          if (failure === "local projection failure") await removeFixtureTrigger();
          expect(await h.consoleRuntime.pullOutboxOnce()).toMatchObject({ acked: true });
        }
        expect([...(await consoleBindings())]).toEqual(bindings);
      }
    } finally {
      h.setGatewayInterceptor(null);
      if (failure === "local projection failure") await removeFixtureTrigger();
    }
  });

  test.each([
    "missing_revision",
    "null",
    "empty",
    "missing_provider",
    "invalid_provider",
    "wrong_channel",
    "stale_source",
    "zero_revision",
    "negative_revision",
    "fractional_revision",
    "unsafe_revision",
    "active_without_proof",
    "outdated_proof",
  ] as const)(
    "property: a Gateway channel acknowledgment with %s must leave the sync unconfirmed",
    async (variant) => {
      const name = `channel-without-accepted-binding-${variant}`;
      h.setGatewayInterceptor(async (url, init, forward) => {
        const response = await forward();
        if (
          init?.method !== "PUT" ||
          new URL(url).pathname !== "/internal/v1/channels" ||
          !response.ok
        )
          return response;
        if (variant === "empty" || variant === "null") {
          await response.body?.cancel();
          return variant === "null" ? Response.json(null) : new Response("");
        }
        const binding = await response.json();
        const invalidBinding = {
          missing_revision: { config_revision: undefined },
          missing_provider: { adapter_version_id: undefined },
          invalid_provider: { adapter_version_id: 42 },
          wrong_channel: { id: crypto.randomUUID() },
          stale_source: { source_revision: 0 },
          zero_revision: { config_revision: 0 },
          negative_revision: { config_revision: -1 },
          fractional_revision: { config_revision: 1.5 },
          unsafe_revision: { config_revision: Number.MAX_SAFE_INTEGER + 1 },
          active_without_proof: { state: "ACTIVE", verified_connection_revision: null },
          outdated_proof: { connection_revision: 2, verified_connection_revision: 1 },
        }[variant];
        return Response.json({ ...binding, ...invalidBinding });
      });
      try {
        const created = await h.adminApi("POST", "/admin/v1/channels", adminAccess, {
          account_id: accountId,
          name,
          adapter_version_id: builtinAdapterVersionId("openai"),
          base_url: h.mockUrl,
          api_key: "fixture-binding-response",
        });
        expect(created.status).toBe(502);
        expect(created.data).toMatchObject({ error: { code: "gateway_invalid_response" } });
        const [channel] = await h.conDb`
        SELECT provider_binding_revision, synced_revision, sync_status FROM public.channels WHERE name = ${name}
      `;
        expect(channel).toEqual({
          provider_binding_revision: "0",
          synced_revision: 0,
          sync_status: "FAILED",
        });
      } finally {
        h.setGatewayInterceptor(null);
      }
    },
  );

  test("property: a Console without periodic pulls applies a published channel revision only with a complete snapshot", async () => {
    const created = await h.adminApi<{ id: string; providerBindingRevision: number }>(
      "POST",
      "/admin/v1/channels",
      adminAccess,
      {
        account_id: accountId,
        name: "channel-without-periodic-outbox",
        adapter_version_id: builtinAdapterVersionId("openai"),
        base_url: h.mockUrl,
        api_key: "fixture-binding-snapshot",
      },
    );
    expect(created.status).toBe(201);
    const id = created.data.id;
    const provider = builtinAdapterVersionId("anthropic");
    const revision = created.data.providerBindingRevision + 1;
    await createPluginReleaseRepository(h.gwDb).publish({
      id: crypto.randomUUID(),
      actor: "catalog-fixture",
      expected_epoch: await h.gateway.catalog.getEpoch(),
      request_digest: "a".repeat(64),
      rollback_of: null,
      changes: [
        {
          before: { channel_id: id, adapter_version_id: builtinAdapterVersionId("openai") },
          after: { channel_id: id, adapter_version_id: provider },
        },
      ],
    });
    const read = async () => {
      const list = await h.adminApi<{ items: { id: string }[] }>(
        "GET",
        "/admin/v1/channels",
        adminAccess,
      );
      expect(list.status).toBe(200);
      return list.data.items.find((item) => item.id === id);
    };
    let partial = true;
    const delivered: string[] = [];
    h.setGatewayInterceptor(async (url, init, forward) => {
      const { pathname } = new URL(url);
      if (pathname === "/internal/v1/catalog/inventory")
        return new Response("Inventory unavailable", { status: 503 });
      if (init?.method === "GET" && pathname === "/internal/v1/channels") {
        delivered.push(partial ? "partial" : "complete");
        if (!partial) return forward();
        return Response.json({
          items: [{ id, adapter_version_id: provider, config_revision: revision }],
        });
      }
      return forward();
    });
    try {
      expect(await read()).toMatchObject({
        adapterVersionId: builtinAdapterVersionId("openai"),
        providerBindingRevision: created.data.providerBindingRevision,
      });
      partial = false;
      expect(await read()).toMatchObject({
        adapterVersionId: provider,
        providerBindingRevision: revision,
        connectionRevision: 2,
        verifiedConnectionRevision: null,
      });
      expect(delivered).toEqual(["partial", "complete"]);
    } finally {
      h.setGatewayInterceptor(null);
    }
    const [saved] = await h.conDb`
      SELECT adapter_version_id, provider_binding_revision::float8 AS revision
      FROM public.channels WHERE id = ${id}
    `;
    expect(saved).toEqual({ adapter_version_id: provider, revision });
  });

  test("property: Console lists the highest projected channel revision regardless of event order or replay", async () => {
    const permutations = [
      [0, 1, 2],
      [0, 2, 1],
      [1, 0, 2],
      [1, 2, 0],
      [2, 0, 1],
      [2, 1, 0],
    ];
    for (const permutation of permutations) {
      const created = await h.adminApi<{
        id: string;
        adapterVersionId: string;
        providerBindingRevision: number;
      }>("POST", "/admin/v1/channels", adminAccess, {
        account_id: accountId,
        name: `projection-permutation-${permutation.join("")}`,
        adapter_version_id: builtinAdapterVersionId("openai"),
        base_url: h.mockUrl,
        api_key: "fixture-projection",
      });
      expect(created.status).toBe(201);
      const createdChannel = created.data;
      const bindings = [1, 2, 3].map((delta) => ({
        id: createdChannel.id,
        adapter_version_id: crypto.randomUUID(),
        config_revision: createdChannel.providerBindingRevision + delta,
      }));
      const events = bindings.map((binding, index) => ({
        event_id: crypto.randomUUID(),
        seq: String(index + 10),
        kind: "catalog.channel_bindings_changed",
        created_at: new Date().toISOString(),
        payload: { bindings: [binding] },
      }));
      h.setGatewayInterceptor(async (url, init, forward) => {
        if (init?.method === "GET" && new URL(url).pathname === "/internal/v1/channels") {
          return Response.json({
            items: [
              {
                id: createdChannel.id,
                adapter_version_id: createdChannel.adapterVersionId,
                config_revision: createdChannel.providerBindingRevision,
              },
            ],
          });
        }
        return forward();
      });
      try {
        for (const index of [...permutation, permutation[0]!]) {
          const delivered = await h.adminApi<{ ingested: number }>(
            "POST",
            "/internal/outbox/events",
            h.outboxToken,
            { events: [events[index]!] },
          );
          expect(delivered.status, JSON.stringify(delivered.data)).toBe(200);
        }
        const listing = await h.adminApi<{ items: { id: string }[] }>(
          "GET",
          "/admin/v1/channels",
          adminAccess,
        );
        expect(listing.status).toBe(200);
        expect(listing.data.items.find(({ id }) => id === createdChannel.id)).toMatchObject({
          adapterVersionId: bindings[2]!.adapter_version_id,
          providerBindingRevision: bindings[2]!.config_revision,
        });
      } finally {
        h.setGatewayInterceptor(null);
      }
    }
  });

  test("symptom: replaying a superseded plugin release writes an outdated channel binding back to Console", async () => {
    const installed = await h.adminApi<{ id: string; config_epoch: number }>(
      "POST",
      "/admin/v1/plugins/builtins/minimax/install",
      adminAccess,
      {},
    );
    expect(installed.status).toBe(200);

    const videoCh = await h.adminApi<{ id: string }>("POST", "/admin/v1/channels", adminAccess, {
      account_id: accountId,
      name: "plugin-bound-ch",
      adapter_version_id: builtinAdapterVersionId("openai"),
      base_url: h.mockUrl,
      api_key: "sk-video-1",
    });
    expect(videoCh.status).toBe(201);

    const [initialBinding] = await h.gwDb`
      SELECT adapter_version_id FROM public.channels WHERE id = ${videoCh.data.id}
    `;
    const previousRelease = {
      id: crypto.randomUUID(),
      expected_epoch: h.gateway.snapshot.get().epoch,
      targets: [
        { channel_id: videoCh.data.id, adapter_version_id: initialBinding!.adapter_version_id },
      ],
    };
    const patchStarted = Promise.withResolvers<void>();
    const rejectPatch = Promise.withResolvers<void>();
    const staleResponse = Promise.withResolvers<void>();
    const releaseStaleResponse = Promise.withResolvers<void>();
    let dropInitialResponse = true;
    h.setGatewayInterceptor(async (url, init, forward) => {
      const path = new URL(url).pathname;
      if (
        init?.method === "PUT" &&
        path === "/internal/v1/channels" &&
        JSON.parse(String(init.body)).id === videoCh.data.id
      ) {
        patchStarted.resolve();
        await rejectPatch.promise;
        return Response.json(
          { error: { code: "validation_error", message: "rejected fixture edit" } },
          { status: 400 },
        );
      }
      const response = await forward();
      if (
        init?.method === "POST" &&
        path === "/internal/v1/plugin-releases" &&
        JSON.parse(String(init.body)).id === previousRelease.id
      ) {
        if (dropInitialResponse) {
          dropInitialResponse = false;
          await response.body?.cancel();
          return Response.json(
            { error: { code: "upstream_request_timeout", message: "fixture timeout" } },
            { status: 504 },
          );
        }
        staleResponse.resolve();
        await releaseStaleResponse.promise;
      }
      return response;
    });
    const patch = h.adminApi("PATCH", `/admin/v1/channels/${videoCh.data.id}`, adminAccess, {
      rpm: 999,
    });
    let replaying: Promise<{ status: number; data: Record<string, unknown> }> | undefined;
    try {
      await Promise.race([
        patchStarted.promise,
        patch.then(() => {
          throw new Error("Edit ended before reaching Gateway");
        }),
      ]);
      expect(
        (await h.adminApi("POST", "/admin/v1/plugin-releases", adminAccess, previousRelease))
          .status,
      ).toBe(504);
      replaying = h.adminApi<Record<string, unknown>>(
        "POST",
        "/admin/v1/plugin-releases",
        adminAccess,
        previousRelease,
      );
      await Promise.race([
        staleResponse.promise,
        replaying.then(() => {
          throw new Error("Replay ended before the previous Gateway response was captured");
        }),
      ]);
      const published = await h.adminApi("POST", "/admin/v1/plugin-releases", adminAccess, {
        id: crypto.randomUUID(),
        expected_epoch: h.gateway.snapshot.get().epoch,
        targets: [{ channel_id: videoCh.data.id, adapter_version_id: installed.data.id }],
      });
      expect(published.status).toBe(200);
      expect(
        await h.conDb`SELECT adapter_version_id FROM public.channels WHERE id = ${videoCh.data.id}`,
      ).toEqual([{ adapter_version_id: installed.data.id }]);
      rejectPatch.resolve();
      expect((await patch).status).toBe(400);
    } finally {
      rejectPatch.resolve();
      releaseStaleResponse.resolve();
      h.setGatewayInterceptor(null);
    }
    const replay = (await replaying)!;
    expect(replay.status).toBe(200);
    expect(replay.data.changes).toMatchObject([{ after: previousRelease.targets[0] }]);
    expect(replay.data.channel_bindings).toMatchObject([
      { id: videoCh.data.id, adapter_version_id: initialBinding!.adapter_version_id },
    ]);
    expect(
      await h.conDb`SELECT adapter_version_id FROM public.channels WHERE id = ${videoCh.data.id}`,
    ).toEqual([{ adapter_version_id: installed.data.id }]);
    expect(await h.consoleRuntime.pullOutboxOnce()).toMatchObject({ acked: true });

    const channels = await h.adminApi<{ items: { id: string; adapterVersionId: string | null }[] }>(
      "GET",
      "/admin/v1/channels",
      adminAccess,
    );
    expect(channels.data.items.find((c) => c.id === videoCh.data.id)?.adapterVersionId).toBe(
      installed.data.id,
    );

    const forbiddenBindingEdit = await h.adminApi(
      "PATCH",
      `/admin/v1/channels/${videoCh.data.id}`,
      adminAccess,
      { adapter_version_id: null },
    );
    expect(forbiddenBindingEdit.status).toBe(400);

    const normalEdit = await h.adminApi<{ rpm: number; syncStatus: string }>(
      "PATCH",
      `/admin/v1/channels/${videoCh.data.id}`,
      adminAccess,
      { rpm: 777, api_key: "sk-video-rotated" },
    );
    expect(normalEdit.status).toBe(200);
    expect(normalEdit.data.rpm).toBe(777);
    expect(normalEdit.data.syncStatus).toBe("SYNCED");

    const gwChannel = await h.gwDb<{ adapter_version_id: string | null; rpm: number }[]>`
    SELECT adapter_version_id::text AS adapter_version_id, rpm
    FROM public.channels
    WHERE id = ${videoCh.data.id}::uuid
  `;
    expect(gwChannel[0]).toEqual({ adapter_version_id: installed.data.id, rpm: 777 });
  });
}
