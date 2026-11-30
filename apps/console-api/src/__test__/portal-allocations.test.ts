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
