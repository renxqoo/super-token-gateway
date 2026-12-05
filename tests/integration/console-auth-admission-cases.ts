import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import { verifier } from "@gateway/runtime";
import { h, adminSession } from "./console-auth-fixture.ts";

export function registerAdmissionCases() {
  test.each([
    { renewals: 1, acceptFirst: false, finalRole: "VIEWER" },
    { renewals: 1, acceptFirst: true, finalRole: "VIEWER" },
    { renewals: 2, acceptFirst: false, finalRole: "FINANCE" },
    { renewals: 2, acceptFirst: true, finalRole: "FINANCE" },
  ])(
    "after $renewals expired invitations only the $finalRole replacement grants membership (accept first: $acceptFirst)",
    async ({ renewals, acceptFirst, finalRole }) => {
      const suffix = `${renewals}-${acceptFirst ? "first" : "last"}`;
      const owner = await h.registerUser(`invite-renewal-owner-${suffix}@example.com`);
      const recipient = await h.registerUser(`invite-renewal-recipient-${suffix}@example.com`);
      const org = await h.seedLegacyOrganization(owner.accessToken, {
        name: "Invite Renewal",
        slug: `invite-renewal-${suffix}`,
      });
      expect(org.status).toBe(201);
      const invite = async (role: string) => {
        const result = await h.clientApi<{ id: string; token: string }>(
          "POST",
          `/api/v1/orgs/${org.data.id}/invitations`,
          owner.accessToken,
          { email: recipient.user.email, role },
        );
        expect(result.status).toBe(201);
        return result.data;
      };
      const accept = (token: string) =>
        h.clientApi("POST", `/api/v1/invitations/${token}/accept`, recipient.accessToken);
      const expired = [];
      for (let generation = 0; generation < renewals; generation++) {
        const invitation = await invite("DEVELOPER");
        await h.conDb`UPDATE public.org_invitations SET expires_at = now() - interval '1 minute' WHERE id = ${invitation.id}`;
        expired.push(invitation);
      }
      const replacement = await invite(finalRole);
      const acceptReplacement = async () => {
        expect(await accept(replacement.token)).toMatchObject({
          status: 200,
          data: { ok: true, org_id: org.data.id, role: finalRole },
        });
      };
      if (acceptFirst) await acceptReplacement();
      for (const old of expired)
        expect(await accept(old.token)).toMatchObject({
          status: 404,
          data: { error: { code: "not_found" } },
        });
      if (!acceptFirst) await acceptReplacement();
      expect(
        await h.conDb`SELECT role FROM public.org_members WHERE org_id = ${org.data.id}
        AND user_id = ${recipient.user.id}`,
      ).toEqual([{ role: finalRole }]);
    },
  );

  test("only sk_ billingAccount keys are accepted by authentication, import, and issuance", async () => {
    const owner = await h.registerUser("key-format-owner@example.com");
    const keyPath = `/api/v1/billing-accounts/${owner.defaultBillingAccountId}/api-keys`;
    const modelsStatus = async (key: string) => {
      const response = await fetch(`${h.gatewayPublicUrl}/v1/models`, {
        headers: { authorization: `Bearer ${key}` },
      });
      await response.body?.cancel();
      return response.status;
    };
    type IssuedKey = { id: string; key: string; keyPrefix: string };
    const created = await h.clientApi<IssuedKey>("POST", keyPath, owner.accessToken, {
      name: "Key to rotate",
    });
    expect(created.status).toBe(201);
    const keyFormat = /^sk_[A-Za-z0-9_-]{43}$/;
    expect(created.data.key).toMatch(keyFormat);
    expect(created.data.keyPrefix).toBe(created.data.key.slice(0, 12));
    expect(await modelsStatus(created.data.key)).toBe(200);

    const legacyKey = `gw_${"A".repeat(43)}`;
    const legacyId = crypto.randomUUID();
    await h.gwDb`
    INSERT INTO public.api_keys (id, billing_account_id, name, verifier, prefix)
    VALUES (${legacyId}, ${owner.defaultBillingAccountId}, 'Retired key',
      ${verifier(legacyKey, h.gatewayConfig.keyPepper)}, ${legacyKey.slice(0, 12)})
  `;
    const importedKey = `sk_${"B".repeat(42)}A`;
    const importKey = (key: string) =>
      h.gatewayInternalApi<{ key: string }>("PUT", "/internal/v1/api-keys", {
        billing_account_id: owner.defaultBillingAccountId,
        name: "Imported key",
        raw_key: key,
      });
    const imported = await importKey(importedKey);
    expect(imported.status).toBe(200);
    expect(imported.data.key).toBe(importedKey);
    expect(await modelsStatus(importedKey)).toBe(200);
    expect(await modelsStatus(legacyKey)).toBe(401);
    expect((await importKey(legacyKey)).status).toBe(400);
    expect((await importKey("sk_short")).status).toBe(400);
    expect((await importKey(`${importedKey}\n`)).status).toBe(400);

    const rotated = await h.clientApi<IssuedKey & { old_key_revoke_pending: boolean }>(
      "POST",
      `${keyPath}/${created.data.id}/rotate`,
      owner.accessToken,
    );
    expect(rotated.status).toBe(201);
    expect(rotated.data.key).toMatch(keyFormat);
    expect(rotated.data.keyPrefix).toBe(rotated.data.key.slice(0, 12));
    expect(rotated.data.old_key_revoke_pending).toBe(false);
    expect(await modelsStatus(rotated.data.key)).toBe(200);
    expect(await modelsStatus(created.data.key)).toBe(401);
  });

  test.each([1, 10, 21, 31])(
    "symptom: UUID spelling mask %i rejects valid Key updates or allows self-rotation",
    async (mask) => {
      const accountId = `abcedf00-0000-4000-8000-0000000001${mask.toString().padStart(2, "0")}`;
      const rootId = `abcedf00-0000-4000-8000-0000000002${mask.toString().padStart(2, "0")}`;
      const keyId = `abcedf00-0000-4000-8000-0000000003${mask.toString().padStart(2, "0")}`;
      const spell = (id: string, uppercase: number) =>
        Array.from(id, (char, index) =>
          uppercase & (1 << (index % 5)) ? char.toUpperCase() : char,
        ).join("");
      const account = await h.gatewayInternalApi("PUT", "/internal/v1/billing-accounts", {
        id: accountId,
        name: "Key scope normalization",
      });
      expect(account.status).toBe(200);
      const create = await h.gatewayInternalApi("PUT", "/internal/v1/api-keys", {
        id: rootId,
        billing_account_id: accountId,
      });
      expect(create.status).toBe(200);
      const update = await h.gatewayInternalApi("PUT", "/internal/v1/api-keys", {
        id: spell(rootId, mask),
        billing_account_id: spell(accountId, mask ^ 0b10101),
        name: "Updated Key",
      });
      const selfRotation = await h.gatewayInternalApi("PUT", "/internal/v1/api-keys", {
        id: spell(rootId, mask),
        billing_account_id: spell(accountId, mask),
        rotated_from_key_id: rootId,
      });
      expect([update, selfRotation]).toMatchObject([
        { status: 200, data: { id: rootId, billing_account_id: accountId, name: "Updated Key" } },
        { status: 409 },
      ]);
      const rotation = await h.gatewayInternalApi("PUT", "/internal/v1/api-keys", {
        id: spell(keyId, mask),
        billing_account_id: spell(accountId, mask),
        rotated_from_key_id: spell(rootId, mask),
      });
      expect(rotation).toMatchObject({ status: 200, data: { id: keyId } });
      const [stored] = await h.gwDb.unsafe(
        "SELECT resource_scope_id FROM public.api_keys WHERE id = $1",
        [keyId],
      );
      expect(stored?.resource_scope_id).toBe(rootId);
    },
  );

  test("organization admission retries an unavailable Gateway and applies to a replica with a stale snapshot", async () => {
    const user = await h.registerUser("admission-retry@example.com");
    const { defaultOrgId: orgId, defaultBillingAccountId: billingAccountId } = user;
    const key = await h.clientApi<{ key: string }>(
      "POST",
      `/api/v1/billing-accounts/${billingAccountId}/api-keys`,
      user.accessToken,
      { name: "Replica admission" },
    );
    expect(key.status).toBe(201);
    const replica = createGatewayRuntime({
      config: { ...h.gatewayConfig, snapshotPollMs: 0 },
      db: h.gwDb,
      wasmExecutor: null,
    });
    const listModels = () =>
      replica.fetchPublic(
        new Request("http://test/v1/models", {
          headers: { authorization: `Bearer ${key.data.key}` },
        }),
      );
    const setStatus = (status: "SUSPENDED" | "ACTIVE") =>
      h.adminApi("PATCH", `/admin/v1/orgs/${orgId.toUpperCase()}`, adminSession.access, { status });
    const pending = () => h.adminApi("GET", "/admin/v1/sync/organizations", adminSession.access);
    const allowedAtConsole = () =>
      h.clientApi("GET", `/api/v1/billing-accounts/${billingAccountId}`, user.accessToken);
    try {
      await replica.start();
      const epoch = replica.snapshot.get().epoch;
      expect((await listModels()).status).toBe(200);
      const admissionPath = `/internal/v1/console/organizations/${orgId}/admission`;
      h.setGatewayInterceptor(async (url, init, forward) =>
        init?.method === "PUT" && new URL(url).pathname === admissionPath
          ? new Response(null, { status: 503 })
          : forward(),
      );
      expect(await setStatus("SUSPENDED")).toMatchObject({
        status: 202,
        data: {
          status: "ACTIVE",
          requested_status: "SUSPENDED",
          inference_sync_pending: true,
          inference_revision: 1,
        },
      });
      expect((await listModels()).status).toBe(200);
      expect((await allowedAtConsole()).status).toBe(403);
      expect((await pending()).data).toEqual({ pending: 1 });
      h.setGatewayInterceptor(null);
      expect(
        (await h.adminApi("POST", "/admin/v1/sync/reconcile", adminSession.access)).data,
      ).toMatchObject({
        failed: 0,
      });
      expect((await pending()).data).toEqual({ pending: 0 });
      const denied = await listModels();
      expect(denied.status).toBe(403);
      expect(await denied.json()).toMatchObject({ error: { code: "org_suspended" } });
      expect(
        (
          await h.gatewayInternalApi("PUT", "/internal/v1/billing-accounts", {
            id: billingAccountId,
            name: "Catalog update without organization reference",
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await h.gatewayInternalApi("PUT", "/internal/v1/billing-accounts", {
            id: billingAccountId,
            name: "Catalog must preserve binding",
            external_ref: null,
          })
        ).status,
      ).toBe(409);
      const primary = await fetch(`${h.gatewayPublicUrl}/v1/models`, {
        headers: { authorization: `Bearer ${key.data.key}` },
      });
      expect(primary.status).toBe(403);
      expect(await primary.json()).toMatchObject({ error: { code: "org_suspended" } });

      h.setGatewayInterceptor(async (url, init, forward) => {
        const response = await forward();
        if (init?.method !== "PUT" || new URL(url).pathname !== admissionPath) return response;
        expect(response.status).toBe(200);
        await response.body?.cancel();
        return new Response(null, { status: 503 });
      });
      expect(await setStatus("ACTIVE")).toMatchObject({
        status: 202,
        data: {
          status: "SUSPENDED",
          requested_status: "ACTIVE",
          inference_sync_pending: true,
          inference_revision: 2,
        },
      });
      expect((await listModels()).status).toBe(200);
      expect((await allowedAtConsole()).status).toBe(403);
      h.setGatewayInterceptor(null);
      expect(
        (await h.adminApi("POST", "/admin/v1/sync/reconcile", adminSession.access)).data,
      ).toMatchObject({
        failed: 0,
      });
      expect((await allowedAtConsole()).status).toBe(200);
      expect(
        (await h.gatewayInternalApi("PUT", admissionPath, { suspended: true, source_revision: 1 }))
          .status,
      ).toBe(409);
      expect((await listModels()).status).toBe(200);
      expect(replica.snapshot.get().epoch).toBe(epoch);
      expect((await pending()).data).toEqual({ pending: 0 });
    } finally {
      h.setGatewayInterceptor(null);
      await replica.close();
    }
  });
}
