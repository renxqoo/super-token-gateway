type AllocationIntent = {
  path: string;
  body: { operation_id: string; [key: string]: unknown };
  note: string;
};

type AllocationReceipt = { operation_id?: string; status?: string };

export function createPortalAllocationOperations(
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem">,
  userId: string,
  accountPath: string,
  request: (
    path: string,
    method?: "POST",
    body?: AllocationIntent["body"],
  ) => Promise<AllocationReceipt>,
) {
  const key = "stg:allocation:" + userId + ":" + accountPath;
  function pending(): AllocationIntent | undefined {
    const raw = storage.getItem(key);
    return raw ? (JSON.parse(raw) as AllocationIntent) : undefined;
  }
  async function submit(intent?: AllocationIntent) {
    const previous = pending();
    const operation = previous ?? intent;
    if (!operation) return { status: "ABSENT" as const };
    storage.setItem(key, JSON.stringify(operation));
    const id = operation.body.operation_id;
    let receipt: AllocationReceipt | undefined;
    try {
      receipt = await request(operation.path, "POST", operation.body);
    } catch (error) {
      if (
        error instanceof Error &&
        "status" in error &&
        typeof error.status === "number" &&
        error.status >= 400 &&
        error.status < 500 &&
        (!previous || [400, 409, 422].includes(error.status))
      ) {
        storage.removeItem(key);
        throw error;
      }
    }
    if (receipt?.status !== "APPLIED" || receipt.operation_id !== id) {
      try {
        receipt = await request(accountPath + "/member-allocation-operations/" + id);
      } catch {
        return { status: "PENDING" as const, operation };
      }
      if (receipt.status !== "APPLIED" || receipt.operation_id !== id)
        return { status: "PENDING" as const, operation };
    }
    storage.removeItem(key);
    return { status: "APPLIED" as const, operation };
  }
  return { pending, submit };
}
