import { expect, test } from "bun:test";
import { createConsoleTestHarness } from "./helpers/console-harness.ts";

test("symptom: supplier balances read outside the current Console page and cannot fail independently of account state", async () => {
  const h = await createConsoleTestHarness({ enableWorker: false });
  try {
    const { accessToken } = await h.bootstrapAdmin();
    const accountPath = "/admin/v1/upstream-accounts";
    const balanceQuery = "/internal/v1/supplier-balances";
    const create = async (name: string) => {
      const created = await h.adminApi<{ id: string }>("POST", accountPath, accessToken, { name });
      expect(created.status).toBe(201);
      return created.data.id;
    };
    const funded = await create("Funded supplier");
    const empty = await create("Empty supplier");
    const recharge = await h.adminApi("POST", `${accountPath}/${funded}/recharges`, accessToken, {
      currency: "CNY",
      amount_decimal: "7.000000000000000001",
      external_ref: "balance-page-funding",
    });
    expect(recharge.status).toBe(200);
    const unknown = crypto.randomUUID();
    const detail = (id: string) =>
      h.adminApi<{ items: unknown[] }>("GET", `${accountPath}/${id}/balances`, accessToken);
    expect(await detail(empty)).toMatchObject({ status: 200, data: { items: [] } });
    expect((await detail(unknown)).status).toBe(404);
    const query = (ids: string[]) =>
      h.gatewayInternalApi<{ items: { account_id: string }[] }>(
        "GET",
        `${balanceQuery}?account_ids=${ids.join(",")}`,
      );
    const ids = [
      funded,
      funded.toUpperCase(),
      empty,
      unknown,
      ...Array.from({ length: 196 }, () => crypto.randomUUID()),
    ];
    const maxPage = await query(ids);
    expect(maxPage.status).toBe(200);
    expect(maxPage.data.items.map(({ account_id }) => account_id).sort()).toEqual(
      [funded, empty].sort(),
    );
    expect((await query([...ids, unknown])).status).toBe(400);
    const [audit] = await h.gwDb<{ count: number }[]>`
      SELECT count(*)::int AS count FROM public.admin_audit_events WHERE target = ${balanceQuery}
    `;
    expect(audit?.count).toBe(0);

    const batches: (string | null)[] = [];
    let override: (() => Response) | undefined;
    h.setGatewayInterceptor(async (url, init, forward) => {
      const requestUrl = new URL(url);
      if (requestUrl.pathname !== balanceQuery) return forward();
      expect(init?.method).toBe("GET");
      batches.push(requestUrl.searchParams.get("account_ids"));
      return override ? override() : forward();
    });
    type Page = {
      gateway_state_available: boolean;
      items: { id: string; gateway_state?: string; balances?: unknown[] }[];
    };
    const page = (offset: number) =>
      h.adminApi<Page>("GET", `${accountPath}?limit=1&offset=${offset}`, accessToken);

    for (const [offset, id, balances] of [
      [0, empty, []],
      [
        1,
        funded,
        [expect.objectContaining({ currency: "CNY", balance_decimal: "7.000000000000000001" })],
      ],
    ] as const) {
      const result = await page(offset);
      expect(result.status).toBe(200);
      expect(result.data.items).toMatchObject([{ id, gateway_state: "ACTIVE", balances }]);
    }
    expect(batches).toEqual([empty, funded]);

    override = () => new Response(null, { status: 503 });
    for (const [offset, id] of [empty, funded].entries()) {
      const result = await page(offset);
      expect(result.status).toBe(200);
      expect(result.data.gateway_state_available).toBe(true);
      expect(result.data.items).toMatchObject([{ id, gateway_state: "ACTIVE" }]);
      expect(result.data.items[0]?.balances).toBeUndefined();
    }
    expect((await page(2)).data.items).toEqual([]);
    expect(batches).toHaveLength(4);

    for (const accountIds of [[funded], [empty, empty]]) {
      override = () =>
        Response.json({
          items: accountIds.map((account_id) => ({ account_id, state: "ACTIVE", balances: [] })),
        });
      expect(await detail(empty)).toMatchObject({
        status: 502,
        data: { error: { code: "gateway_invalid_response" } },
      });
    }
  } finally {
    await h.close();
  }
});
