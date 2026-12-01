import { expect, test } from "bun:test";
import { createPortalAllocationOperations } from "../portal-allocations.ts";

test.each(["grant", "revoke"] as const)(
  "symptom: rendering a new portal view after an ambiguous %s loses the original operation",
  async (action) => {
    const storage = new Map<string, string>();
    const local = {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    };
    const account = "/billing-accounts/company";
    const path = account + "/member-allocations" + (action === "revoke" ? "/grant-id/revoke" : "");
    const body = {
      operation_id: "original-operation",
      amount_atoms: "50",
      reason: "Approved intent",
    };
    const intent = { path, body, note: "done" };
    const storedIntents = new Map<string, unknown>();
    let sent = 0;
    let missing = true;
    let expiredSession = false;
    const request: Parameters<typeof createPortalAllocationOperations>[3] = async (
      url,
      method,
      data,
    ) => {
      if (!method) {
        expect(url).toBe(account + "/member-allocation-operations/" + body.operation_id);
        throw new Error("status lookup unavailable");
      }
      expect(url).toBe(path);
      if (expiredSession) throw Object.assign(new Error("Session expired"), { status: 401 });
      sent++;
      if (data && !storedIntents.has(data.operation_id)) storedIntents.set(data.operation_id, data);
      if (missing) throw new Error("reply lost");
      return { status: "APPLIED", operation_id: data!.operation_id };
    };
    const operations = (user = "actor", scope = account) =>
      createPortalAllocationOperations(local, user, scope, request);
    expect(await operations().submit(intent)).toMatchObject({ status: "PENDING" });
    expect(operations("different-user").pending()).toBeUndefined();
    expect(operations("actor", "/billing-accounts/other").pending()).toBeUndefined();
    expect(operations().pending()).toEqual(intent);
    expiredSession = true;
    expect(await operations().submit()).toMatchObject({ status: "PENDING" });
    expect(operations().pending()).toEqual(intent);
    expiredSession = false;
    missing = false;
    expect(
      await operations().submit({
        ...intent,
        body: { ...body, operation_id: "replacement", amount_atoms: "999" },
      }),
    ).toEqual({ status: "APPLIED", operation: intent });
    expect(sent).toBe(2);
    expect([...storedIntents]).toEqual([[body.operation_id, body]]);
    expect(operations().pending()).toBeUndefined();
  },
);

test.each(["post acknowledgment", "status acknowledgment", "definitive rejection"] as const)(
  "property: an older allocation's delayed %s preserves the next pending intent across portal views",
  async (lateResult) => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    };
    const account = "/billing-accounts/example";
    const second = {
      path: account + "/member-allocations/lot/revoke",
      note: "second",
      body: { operation_id: "second", amount_atoms: "7" },
    };
    const first = {
      path: account + "/member-allocations",
      note: "first",
      body: { operation_id: "first", amount_atoms: "31" },
    };
    const release = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    const pendingView = () =>
      createPortalAllocationOperations(storage, "owner", account, async () => ({}));
    const delayed = createPortalAllocationOperations(
      storage,
      "owner",
      account,
      async (_, method) => {
        if (lateResult === "status acknowledgment" && method) return { status: "PENDING" };
        started.resolve();
        await release.promise;
        if (lateResult === "definitive rejection")
          throw Object.assign(new Error("Conflicting intent"), { status: 409 });
        return { operation_id: "first", status: "APPLIED" };
      },
    );
    expect((await pendingView().submit(first)).status).toBe("PENDING");
    const retry = delayed.submit();
    await started.promise;
    try {
      const confirmed = createPortalAllocationOperations(storage, "owner", account, async () => ({
        operation_id: "first",
        status: "APPLIED",
      }));
      expect((await confirmed.submit()).status).toBe("APPLIED");
      expect((await pendingView().submit(second)).status).toBe("PENDING");
    } finally {
      release.resolve();
    }
    if (lateResult === "definitive rejection")
      await expect(retry).rejects.toThrow("Conflicting intent");
    else expect((await retry).status).toBe("APPLIED");
    expect(pendingView().pending()).toEqual(second);
  },
);
