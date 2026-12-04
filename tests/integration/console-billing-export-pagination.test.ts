import { expect, test } from "bun:test";
import { createConsoleTestHarness } from "./helpers/console-harness.ts";

const cutoff = "2000-01-05T00:00:00Z";

function billingRowId(index: number) {
  return `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
}

test.each(["charges", "transactions"] as const)(
  "symptom: %s CSV duplicates the page boundary when a late commit sorts ahead of the next page",
  async (kind) => {
    const h = await createConsoleTestHarness({ enableWorker: false });
    try {
      const owner = await h.registerUser(`csv-keyset-${kind}@example.test`);
      const account = owner.defaultBillingAccountId;
      const basePath = `/api/v1/billing-accounts/${account}`;
      expect(
        (
          await h.clientApi("POST", `${basePath}/api-keys`, owner.accessToken, {
            name: "Export account",
          })
        ).status,
      ).toBe(201);

      const known = Array.from({ length: 202 }, (_, index) => ({
        id: billingRowId(index + 1),
        created_at:
          index === 0
            ? "2000-01-01T00:00:00.000122Z"
            : index <= 2
              ? "2000-01-01T00:00:00.000123Z"
              : "2000-01-01T00:00:00.000124Z",
      }));
      async function writeRows(rows: typeof known) {
        if (kind === "charges") {
          await h.gwDb`INSERT INTO public.billing_charges
            (id, request_id, billing_account_id, wallet_id, model, operation, currency,
             usage_digest, customer_atoms, funded_atoms, outcome, created_at)
            SELECT rows.id, gen_random_uuid(), wallets.billing_account_id, wallets.id, 'test-model',
                   'chat', 'USD', repeat('a',64), 1, 1, 'SETTLED', rows.created_at
            FROM public.wallets wallets
            CROSS JOIN jsonb_to_recordset(${JSON.stringify(rows)}::text::jsonb) AS rows(id uuid, created_at timestamptz)
            WHERE wallets.billing_account_id = ${account}`;
        } else {
          await h.gwDb`INSERT INTO public.funding_operations
            (id, side, entity_id, kind, external_ref, currency, amount_atoms, fingerprint, created_at)
            SELECT rows.id, 'CUSTOMER', wallets.id, 'CREDIT', rows.id::text, 'USD', 1,
                   repeat('a',64), rows.created_at
            FROM public.wallets wallets
            CROSS JOIN jsonb_to_recordset(${JSON.stringify(rows)}::text::jsonb) AS rows(id uuid, created_at timestamptz)
            WHERE wallets.billing_account_id = ${account}`;
        }
      }
      await writeRows(known);

      const apiPath =
        kind === "charges" ? "/internal/v1/charges" : "/internal/v1/funding-operations";
      let lateCommitted = false;
      h.setGatewayInterceptor(async (url, _init, forward) => {
        const request = new URL(url);
        if (request.pathname !== apiPath) return forward();
        expect(request.searchParams.get("to")).toBe(cutoff);
        const page = await forward();
        if (!lateCommitted) {
          expect(page.status).toBe(200);
          await writeRows([{ id: billingRowId(203), created_at: "2000-01-02T00:00:00Z" }]);
          lateCommitted = true;
        }
        return page;
      });

      const url = new URL(`${h.clientUrl}${basePath}/export`);
      url.searchParams.set("type", kind);
      url.searchParams.set("to", cutoff);
      const response = await fetch(url, {
        headers: { authorization: `Bearer ${owner.accessToken}` },
      });
      expect(response.status).toBe(200);
      const exported = (await response.text())
        .trim()
        .split("\n")
        .slice(1)
        .map((row) => row.split(",")[0]);
      expect(lateCommitted).toBe(true);
      expect(exported).toEqual(known.map(({ id }) => id).reverse());
    } finally {
      await h.close();
    }
  },
);
