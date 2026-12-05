import { expect, test } from "bun:test";
import { adminAccess, customerAccess, h, orgId } from "./console-finance-fixture.ts";

async function createCurrencyAccount(name: string, slug: string, currency: string) {
  const res = await h.seedLegacyOrganization(customerAccess, {
    name,
    slug,
    billing_currency: currency,
  });
  expect(res.status).toBe(201);
  return res.data.default_billing_account_id;
}

async function setCurrencyDefault(
  currency: string,
  body: Record<string, unknown>,
): Promise<{ status: number; data: Record<string, unknown> }> {
  return h.adminApi<Record<string, unknown>>(
    "PUT",
    `/admin/v1/finance/credit-policy/defaults/${currency}`,
    adminAccess,
    body,
  );
}

async function getWallet(accountId: string) {
  return h.adminApi<Record<string, unknown>>(
    "GET",
    `/admin/v1/finance/billing-accounts/${accountId}/wallet`,
    adminAccess,
  );
}

export function registerCreditPolicyCases() {
  test("per-currency defaults isolate USD from CNY, never overwrite CUSTOM accounts including explicit zero, and sync on reset to INHERIT", async () => {
    const usdInheritId = await h.seedLegacyBillingAccount(orgId, "USD inherit default");
    const usdCustomHighId = await h.seedLegacyBillingAccount(orgId, "USD custom high");
    const usdCustomZeroId = await h.seedLegacyBillingAccount(orgId, "USD custom explicit zero");
    const cnyInheritId = await createCurrencyAccount(
      "CNY inherit default",
      "cny-credit-isolation",
      "CNY",
    );

    await h.consoleRuntime.sync.admission.ensureBillingAccountSynced(usdInheritId);
    await h.consoleRuntime.sync.admission.ensureBillingAccountSynced(usdCustomHighId);
    await h.consoleRuntime.sync.admission.ensureBillingAccountSynced(usdCustomZeroId);
    await h.consoleRuntime.sync.admission.ensureBillingAccountSynced(cnyInheritId);

    const setHigh = await h.adminApi<Record<string, unknown>>(
      "POST",
      `/admin/v1/finance/billing-accounts/${usdCustomHighId}/credit-policy`,
      adminAccess,
      {
        expected_version: "0",
        credit_limit_mode: "CUSTOM",
        credit_limit_decimal: "50",
        wallet_policy_mode: "INHERIT",
      },
    );
    expect(setHigh.status).toBe(200);
    expect(setHigh.data.credit_limit_mode).toBe("CUSTOM");
    expect(setHigh.data.wallet_policy_mode).toBe("INHERIT");

    const setZero = await h.adminApi<Record<string, unknown>>(
      "POST",
      `/admin/v1/finance/billing-accounts/${usdCustomZeroId}/credit-policy`,
      adminAccess,
      {
        expected_version: "0",
        credit_limit_mode: "CUSTOM",
        credit_limit_decimal: "0",
        wallet_policy_mode: "CUSTOM",
        policy: "EARLIEST_EXPIRY",
      },
    );
    expect(setZero.status).toBe(200);
    expect(setZero.data.credit_limit_mode).toBe("CUSTOM");
    expect(setZero.data.wallet_policy_mode).toBe("CUSTOM");

    try {
      const updateUsd = await setCurrencyDefault("USD", {
        default_credit_limit_decimal: "5",
        default_wallet_policy: "CASH_FIRST",
        dry_run: false,
      });
      expect(updateUsd.status).toBe(200);

      const usdInheritWallet = await getWallet(usdInheritId);
      expect(usdInheritWallet.data).toMatchObject({
        credit_limit_decimal: "5.000000000000000000",
        policy: "CASH_FIRST",
        credit_limit_mode: "INHERIT",
        wallet_policy_mode: "INHERIT",
        platform_default_credit_limit_decimal: "5.000000000000000000",
        platform_default_wallet_policy: "CASH_FIRST",
      });

      const usdCustomHighWallet = await getWallet(usdCustomHighId);
      expect(usdCustomHighWallet.data).toMatchObject({
        credit_limit_decimal: "50.000000000000000000",
        policy: "CASH_FIRST",
        credit_limit_mode: "CUSTOM",
        wallet_policy_mode: "INHERIT",
      });

      const usdCustomZeroWallet = await getWallet(usdCustomZeroId);
      expect(usdCustomZeroWallet.data).toMatchObject({
        credit_limit_decimal: "0.000000000000000000",
        policy: "EARLIEST_EXPIRY",
        credit_limit_mode: "CUSTOM",
        wallet_policy_mode: "CUSTOM",
      });

      const cnyWallet = await getWallet(cnyInheritId);
      expect(cnyWallet.data).toMatchObject({
        currency: "CNY",
        credit_limit_decimal: "0.000000000000000000",
        policy: "GIFT_FIRST",
        credit_limit_mode: "INHERIT",
      });

      const resetHighToInherit = await h.adminApi<Record<string, unknown>>(
        "POST",
        `/admin/v1/finance/billing-accounts/${usdCustomHighId}/credit-policy`,
        adminAccess,
        {
          expected_version: String(usdCustomHighWallet.data.credit_policy_version),
          credit_limit_mode: "INHERIT",
        },
      );
      expect(resetHighToInherit.status).toBe(200);
      expect(resetHighToInherit.data).toMatchObject({
        credit_limit_mode: "INHERIT",
        credit_limit_decimal: "5.000000000000000000",
      });

      const defaultsList = await h.adminApi<{
        items: {
          currency: string;
          default_credit_limit_decimal: string;
          inherit_account_count: number;
          custom_account_count: number;
        }[];
      }>("GET", "/admin/v1/finance/credit-policy/defaults", adminAccess);
      expect(defaultsList.status).toBe(200);
      const usdRow = defaultsList.data.items.find((item) => item.currency === "USD");
      const cnyRow = defaultsList.data.items.find((item) => item.currency === "CNY");
      expect(usdRow?.default_credit_limit_decimal).toBe("5.000000000000000000");
      expect(usdRow?.custom_account_count).toBeGreaterThanOrEqual(1);
      expect(cnyRow?.default_credit_limit_decimal).toBe("0.000000000000000000");
    } finally {
      await setCurrencyDefault("USD", {
        default_credit_limit_decimal: "0",
        default_wallet_policy: "GIFT_FIRST",
        dry_run: false,
        reason: "Reset USD default after isolation test",
      });
    }
  });

  test("lowering default requires reason, supports APPLY_AND_FREEZE with CASH unfreeze and PIN_INDEBTED_AS_CUSTOM", async () => {
    const freezeId = await createCurrencyAccount("EUR debt freeze", "eur-debt-freeze", "EUR");
    const pinId = await createCurrencyAccount("EUR debt pin", "eur-debt-pin", "EUR");
    const cleanId = await createCurrencyAccount("EUR debt clean", "eur-debt-clean", "EUR");

    await h.consoleRuntime.sync.admission.ensureBillingAccountSynced(freezeId);
    await h.consoleRuntime.sync.admission.ensureBillingAccountSynced(pinId);
    await h.consoleRuntime.sync.admission.ensureBillingAccountSynced(cleanId);

    try {
      expect(
        (
          await setCurrencyDefault("EUR", {
            default_credit_limit_decimal: "10",
            default_wallet_policy: "GIFT_FIRST",
            dry_run: false,
          })
        ).status,
      ).toBe(200);

      for (const [idx, accountId] of [freezeId, pinId].entries()) {
        const debtAdj = await h.adminApi(
          "POST",
          `/admin/v1/finance/billing-accounts/${accountId}/adjustments`,
          adminAccess,
          {
            external_ref: `eur-debt-${idx}`,
            delta_decimal: "-6",
            force_debt: true,
            reason: "Simulate outstanding credit debt",
          },
        );
        expect(debtAdj.status).toBe(200);
      }

      const missingReason = await setCurrencyDefault("EUR", {
        default_credit_limit_decimal: "2",
        dry_run: false,
      });
      expect(missingReason.status).toBe(400);

      const preview = await setCurrencyDefault("EUR", {
        default_credit_limit_decimal: "2",
        dry_run: true,
        debt_policy: "PIN_INDEBTED_AS_CUSTOM",
      });
      expect(preview.status).toBe(200);
      expect(preview.data.will_freeze_count).toBe(0);
      expect(preview.data.pin_eligible_count).toBe(2);

      const applyPin = await setCurrencyDefault("EUR", {
        default_credit_limit_decimal: "4",
        dry_run: false,
        debt_policy: "PIN_INDEBTED_AS_CUSTOM",
        pin_billing_account_ids: [pinId, freezeId],
        reason: "Lower EUR default while preserving indebted accounts",
      });
      expect(applyPin.status).toBe(200);
      expect(applyPin.data.pinned_custom_count).toBe(2);

      expect((await getWallet(pinId)).data).toMatchObject({
        credit_limit_mode: "CUSTOM",
        credit_limit_decimal: "10.000000000000000000",
        freeze_reason: null,
      });
      expect((await getWallet(cleanId)).data).toMatchObject({
        credit_limit_mode: "INHERIT",
        credit_limit_decimal: "4.000000000000000000",
        freeze_reason: null,
      });

      const freezeWalletBefore = await getWallet(freezeId);
      expect(
        (
          await h.adminApi(
            "POST",
            `/admin/v1/finance/billing-accounts/${freezeId}/credit-policy`,
            adminAccess,
            {
              expected_version: String(freezeWalletBefore.data.credit_policy_version),
              credit_limit_mode: "INHERIT",
            },
          )
        ).status,
      ).toBe(200);

      expect((await getWallet(freezeId)).data).toMatchObject({
        credit_limit_mode: "INHERIT",
        credit_limit_decimal: "4.000000000000000000",
        freeze_reason: "DEBT_EXCEEDS_CREDIT_LIMIT",
      });

      const lowerFreeze = await setCurrencyDefault("EUR", {
        default_credit_limit_decimal: "1",
        dry_run: false,
        debt_policy: "APPLY_AND_FREEZE",
        reason: "Tighten EUR default with freeze enforcement",
      });
      expect(lowerFreeze.status).toBe(200);
      expect((await getWallet(freezeId)).data).toMatchObject({
        credit_limit_decimal: "1.000000000000000000",
        freeze_reason: "DEBT_EXCEEDS_CREDIT_LIMIT",
      });
      expect((await getWallet(pinId)).data).toMatchObject({
        credit_limit_mode: "CUSTOM",
        credit_limit_decimal: "10.000000000000000000",
      });

      const repay = await h.adminApi(
        "POST",
        `/admin/v1/finance/billing-accounts/${freezeId}/topups`,
        adminAccess,
        {
          external_ref: "eur-debt-repay-1",
          amount_decimal: "6",
          reason: "Repay EUR debt",
        },
      );
      expect(repay.status).toBe(200);
      expect((await getWallet(freezeId)).data).toMatchObject({
        debt_decimal: "0.000000000000000000",
        freeze_reason: null,
      });
    } finally {
      await setCurrencyDefault("EUR", {
        default_credit_limit_decimal: "0",
        default_wallet_policy: "GIFT_FIRST",
        dry_run: false,
        reason: "Reset EUR default after debt test",
      });
    }
  });

  test("external gateway drift marks account CONFLICT without overwriting and manual reconcile resolves both directions", async () => {
    const jpyAccountId = await createCurrencyAccount(
      "JPY drift conflict",
      "jpy-drift-conflict",
      "JPY",
    );
    await h.consoleRuntime.sync.admission.ensureBillingAccountSynced(jpyAccountId);

    try {
      expect(
        (
          await setCurrencyDefault("JPY", {
            default_credit_limit_decimal: "100",
            default_wallet_policy: "GIFT_FIRST",
            dry_run: false,
          })
        ).status,
      ).toBe(200);
      expect((await getWallet(jpyAccountId)).data).toMatchObject({
        credit_limit_decimal: "100.000000000000000000",
        credit_policy_version: "1",
        credit_sync_status: "SYNCED",
      });

      const externalBump = await h.gatewayInternalApi(
        "POST",
        `/internal/v1/wallets/${jpyAccountId}/credit-policy`,
        {
          currency: "JPY",
          expected_version: "1",
          credit_limit_atoms: "777000000000000000000",
          policy: "CASH_FIRST",
        },
      );
      expect(externalBump.status).toBe(200);

      const updateJpy = await setCurrencyDefault("JPY", {
        default_credit_limit_decimal: "200",
        default_wallet_policy: "GIFT_FIRST",
        dry_run: false,
      });
      expect(updateJpy.status).toBe(200);
      expect(updateJpy.data.conflict_count).toBe(1);

      expect((await getWallet(jpyAccountId)).data).toMatchObject({
        credit_limit_decimal: "777.000000000000000000",
        policy: "CASH_FIRST",
        credit_sync_status: "CONFLICT",
      });

      const adopt = await h.adminApi<Record<string, unknown>>(
        "POST",
        `/admin/v1/finance/billing-accounts/${jpyAccountId}/credit-policy/reconcile`,
        adminAccess,
        {
          resolution: "ADOPT_GATEWAY_AS_CUSTOM",
          reason: "Keep ops override",
        },
      );
      expect(adopt.status).toBe(200);
      expect(adopt.data).toMatchObject({
        credit_limit_mode: "CUSTOM",
        wallet_policy_mode: "CUSTOM",
        credit_limit_decimal: "777.000000000000000000",
        policy: "CASH_FIRST",
        credit_sync_status: "SYNCED",
      });

      const forceInherit = await h.adminApi<Record<string, unknown>>(
        "POST",
        `/admin/v1/finance/billing-accounts/${jpyAccountId}/credit-policy/reconcile`,
        adminAccess,
        {
          resolution: "FORCE_INHERIT_DEFAULT",
          reason: "Restore platform default",
        },
      );
      expect(forceInherit.status).toBe(200);
      expect(forceInherit.data).toMatchObject({
        credit_limit_mode: "INHERIT",
        wallet_policy_mode: "INHERIT",
        credit_limit_decimal: "200.000000000000000000",
        policy: "GIFT_FIRST",
        credit_sync_status: "SYNCED",
      });
    } finally {
      await setCurrencyDefault("JPY", {
        default_credit_limit_decimal: "0",
        default_wallet_policy: "GIFT_FIRST",
        dry_run: false,
        reason: "Reset JPY default after drift test",
      });
    }
  });

  test("legacy synced accounts auto-classify by gateway credit_policy_version and enterprise accounts are excluded from credit defaults", async () => {
    const inheritId = await createCurrencyAccount(
      "GBP legacy inherit",
      "gbp-legacy-inherit",
      "GBP",
    );
    const customId = await createCurrencyAccount("GBP legacy custom", "gbp-legacy-custom", "GBP");
    const enterpriseId = await createCurrencyAccount("GBP enterprise", "gbp-enterprise", "GBP");

    await h.consoleRuntime.sync.admission.ensureBillingAccountSynced(inheritId);
    await h.consoleRuntime.sync.admission.ensureBillingAccountSynced(customId);
    await h.consoleRuntime.sync.admission.ensureBillingAccountSynced(enterpriseId);

    await h.conDb`UPDATE public.billing_accounts SET enterprise_managed = true WHERE id = ${enterpriseId}`;
    await h.conDb`DELETE FROM public.billing_account_credit_policies WHERE billing_account_id IN (${inheritId}, ${customId}, ${enterpriseId})`;

    expect(
      (
        await h.gatewayInternalApi("POST", `/internal/v1/wallets/${customId}/credit-policy`, {
          currency: "GBP",
          expected_version: "0",
          credit_limit_atoms: "88000000000000000000",
          policy: "EARLIEST_EXPIRY",
        })
      ).status,
    ).toBe(200);

    try {
      const updateGbp = await setCurrencyDefault("GBP", {
        default_credit_limit_decimal: "7",
        default_wallet_policy: "CASH_FIRST",
        dry_run: false,
      });
      expect(updateGbp.status).toBe(200);
      expect(updateGbp.data.adopted_custom_count).toBe(1);

      expect((await getWallet(inheritId)).data).toMatchObject({
        credit_limit_mode: "INHERIT",
        credit_limit_decimal: "7.000000000000000000",
        policy: "CASH_FIRST",
      });
      expect((await getWallet(customId)).data).toMatchObject({
        credit_limit_mode: "CUSTOM",
        wallet_policy_mode: "CUSTOM",
        credit_limit_decimal: "88.000000000000000000",
        policy: "EARLIEST_EXPIRY",
      });
      expect((await getWallet(enterpriseId)).data).toMatchObject({
        enterprise_managed: true,
        credit_limit_decimal: "0.000000000000000000",
        policy: "CASH_FIRST",
      });

      const rejectEnterpriseCredit = await h.adminApi(
        "POST",
        `/admin/v1/finance/billing-accounts/${enterpriseId}/credit-policy`,
        adminAccess,
        {
          expected_version: String((await getWallet(enterpriseId)).data.credit_policy_version),
          credit_limit_mode: "CUSTOM",
          credit_limit_decimal: "10",
        },
      );
      expect(rejectEnterpriseCredit.status).toBe(400);

      const batchReset = await h.adminApi<{
        matched_count: number;
        updated_count: number;
        skipped_count: number;
        items: {
          billing_account_id: string;
          skipped?: boolean;
          skipped_reason?: string;
          credit_limit_mode?: string;
        }[];
      }>("POST", "/admin/v1/finance/credit-policy/batch", adminAccess, {
        scope: "BILLING_ACCOUNTS",
        billing_account_ids: [customId, enterpriseId],
        mode: "INHERIT",
        dry_run: false,
        reason: "Batch reset custom to inherit and skip enterprise",
      });
      expect(batchReset.status).toBe(200);
      expect(batchReset.data.updated_count).toBe(1);
      expect(batchReset.data.skipped_count).toBe(1);
      expect(
        batchReset.data.items.find((item) => item.billing_account_id === enterpriseId),
      ).toMatchObject({
        skipped: true,
        skipped_reason: "enterprise_managed",
      });
      expect((await getWallet(customId)).data).toMatchObject({
        credit_limit_mode: "INHERIT",
        wallet_policy_mode: "INHERIT",
        credit_limit_decimal: "7.000000000000000000",
        policy: "CASH_FIRST",
      });
    } finally {
      await setCurrencyDefault("GBP", {
        default_credit_limit_decimal: "0",
        default_wallet_policy: "GIFT_FIRST",
        dry_run: false,
        reason: "Reset GBP default after legacy & enterprise test",
      });
    }
  });

  test("post-commit 503 during platform default sync converges idempotently via reconciler without false conflict", async () => {
    const chfAccountId = await createCurrencyAccount(
      "CHF post-commit retry",
      "chf-post-commit-retry",
      "CHF",
    );
    await h.consoleRuntime.sync.admission.ensureBillingAccountSynced(chfAccountId);

    try {
      expect(
        (
          await setCurrencyDefault("CHF", {
            default_credit_limit_decimal: "3",
            default_wallet_policy: "GIFT_FIRST",
            dry_run: false,
          })
        ).status,
      ).toBe(200);
      expect((await getWallet(chfAccountId)).data).toMatchObject({
        credit_limit_decimal: "3.000000000000000000",
        credit_policy_version: "1",
        credit_sync_status: "SYNCED",
      });

      const targetPath = `/internal/v1/wallets/${chfAccountId}/credit-policy`;
      let committedStatus = 0;
      h.setGatewayInterceptor(async (url, init, forward) => {
        if (init?.method === "POST" && new URL(url).pathname === targetPath) {
          const response = await forward();
          committedStatus = response.status;
          await response.body?.cancel();
          return new Response("gateway timeout after commit", { status: 503 });
        }
        return forward();
      });

      let updateRes: { status: number; data: Record<string, unknown> };
      try {
        updateRes = await setCurrencyDefault("CHF", {
          default_credit_limit_decimal: "9",
          default_wallet_policy: "CASH_FIRST",
          dry_run: false,
        });
      } finally {
        h.setGatewayInterceptor(null);
      }

      expect(committedStatus).toBe(200);
      expect(updateRes.status).toBe(200);
      expect(updateRes.data.failed_count).toBe(1);
      expect(updateRes.data.conflict_count).toBe(0);
      expect((await getWallet(chfAccountId)).data.credit_sync_status).toBe("FAILED");

      await h.consoleRuntime.sync.reconcilePending();

      expect((await getWallet(chfAccountId)).data).toMatchObject({
        credit_limit_decimal: "9.000000000000000000",
        policy: "CASH_FIRST",
        credit_policy_version: "2",
        credit_sync_status: "SYNCED",
      });
    } finally {
      await setCurrencyDefault("CHF", {
        default_credit_limit_decimal: "0",
        default_wallet_policy: "GIFT_FIRST",
        dry_run: false,
        reason: "Reset CHF default after post-commit retry test",
      });
    }
  });

  test("symptom: first-sync fast-path account survives first default post-commit 503 as INHERIT and flags external drift as CONFLICT", async () => {
    const audFirst503Id = await createCurrencyAccount("AUD first 503", "aud-first-503", "AUD");
    const audDriftId = await createCurrencyAccount("AUD external drift", "aud-drift", "AUD");
    await h.consoleRuntime.sync.admission.ensureBillingAccountSynced(audFirst503Id);
    await h.consoleRuntime.sync.admission.ensureBillingAccountSynced(audDriftId);

    expect(
      (
        await h.gatewayInternalApi("POST", `/internal/v1/wallets/${audDriftId}/credit-policy`, {
          currency: "AUD",
          expected_version: "0",
          credit_limit_atoms: "99000000000000000000",
          policy: "CASH_FIRST",
        })
      ).status,
    ).toBe(200);

    const firstTargetPath = `/internal/v1/wallets/${audFirst503Id}/credit-policy`;
    h.setGatewayInterceptor(async (url, init, forward) => {
      if (init?.method === "POST" && new URL(url).pathname === firstTargetPath) {
        const response = await forward();
        await response.body?.cancel();
        return new Response("post-commit 503", { status: 503 });
      }
      return forward();
    });

    try {
      const updateAud = await setCurrencyDefault("AUD", {
        default_credit_limit_decimal: "10",
        default_wallet_policy: "CASH_FIRST",
        dry_run: false,
      });
      expect(updateAud.status).toBe(200);
      expect(updateAud.data.failed_count).toBe(1);
      expect(updateAud.data.conflict_count).toBe(1);
    } finally {
      h.setGatewayInterceptor(null);
    }

    await h.consoleRuntime.sync.reconcilePending();

    expect((await getWallet(audFirst503Id)).data).toMatchObject({
      credit_limit_mode: "INHERIT",
      wallet_policy_mode: "INHERIT",
      credit_limit_decimal: "10.000000000000000000",
      policy: "CASH_FIRST",
      credit_sync_status: "SYNCED",
    });
    expect((await getWallet(audDriftId)).data).toMatchObject({
      credit_limit_decimal: "99.000000000000000000",
      credit_sync_status: "CONFLICT",
    });

    await setCurrencyDefault("AUD", {
      default_credit_limit_decimal: "0",
      default_wallet_policy: "GIFT_FIRST",
      dry_run: false,
      reason: "Reset AUD default after first-sync 503 test",
    });
  });

  test("symptom: concurrent brand-new currency default creation enforces expected_revision 0 and partial legacy edit preserves untouched credit limit", async () => {
    const [r1, r2] = await Promise.all([
      setCurrencyDefault("CAD", {
        default_credit_limit_decimal: "10",
        expected_revision: 0,
        dry_run: false,
      }),
      setCurrencyDefault("CAD", {
        default_credit_limit_decimal: "20",
        expected_revision: 0,
        dry_run: false,
      }),
    ]);
    expect([r1.status, r2.status].sort()).toEqual([200, 409]);

    const legacyCadId = await createCurrencyAccount(
      "CAD legacy partial",
      "cad-legacy-partial",
      "CAD",
    );
    await h.consoleRuntime.sync.admission.ensureBillingAccountSynced(legacyCadId);
    await h.conDb`DELETE FROM public.billing_account_credit_policies WHERE billing_account_id = ${legacyCadId}`;
    expect(
      (
        await h.gatewayInternalApi("POST", `/internal/v1/wallets/${legacyCadId}/credit-policy`, {
          currency: "CAD",
          expected_version: "1",
          credit_limit_atoms: "42000000000000000000",
          policy: "EARLIEST_EXPIRY",
        })
      ).status,
    ).toBe(200);

    expect((await getWallet(legacyCadId)).data).toMatchObject({
      credit_limit_mode: "CUSTOM",
      wallet_policy_mode: "CUSTOM",
      credit_sync_status: "PENDING",
    });

    const batchSkipLegacy = await h.adminApi<{
      skipped_count: number;
      updated_count: number;
      items: { billing_account_id: string; skipped?: boolean; skipped_reason?: string }[];
    }>("POST", "/admin/v1/finance/credit-policy/batch", adminAccess, {
      scope: "BILLING_ACCOUNTS",
      billing_account_ids: [legacyCadId],
      mode: "CUSTOM",
      only_inherited: true,
      credit_limit_decimal: "1",
      dry_run: false,
      reason: "Skip unadopted legacy custom account",
    });
    expect(batchSkipLegacy.status).toBe(200);
    expect(batchSkipLegacy.data.updated_count).toBe(0);
    expect(batchSkipLegacy.data.skipped_count).toBe(1);
    expect(batchSkipLegacy.data.items[0]?.skipped_reason).toBe("legacy_custom_credit_limit");

    const partialPolicyEdit = await h.adminApi<Record<string, unknown>>(
      "POST",
      `/admin/v1/finance/billing-accounts/${legacyCadId}/credit-policy`,
      adminAccess,
      {
        expected_version: "2",
        policy: "CASH_FIRST",
      },
    );
    expect(partialPolicyEdit.status).toBe(200);
    expect(partialPolicyEdit.data).toMatchObject({
      credit_limit_mode: "CUSTOM",
      credit_limit_decimal: "42.000000000000000000",
      wallet_policy_mode: "CUSTOM",
      policy: "CASH_FIRST",
    });

    const entCadId = await createCurrencyAccount(
      "CAD enterprise conflict",
      "cad-ent-conflict",
      "CAD",
    );
    await h.consoleRuntime.sync.admission.ensureBillingAccountSynced(entCadId);
    await h.conDb`UPDATE public.billing_accounts SET enterprise_managed = true WHERE id = ${entCadId}`;
    await h.conDb`DELETE FROM public.billing_account_credit_policies WHERE billing_account_id = ${entCadId}`;

    const rejectAdopt = await h.adminApi(
      "POST",
      `/admin/v1/finance/billing-accounts/${entCadId}/credit-policy/reconcile`,
      adminAccess,
      { resolution: "ADOPT_GATEWAY_AS_CUSTOM" },
    );
    expect(rejectAdopt.status).toBe(400);

    const forceZero = await h.adminApi<Record<string, unknown>>(
      "POST",
      `/admin/v1/finance/billing-accounts/${entCadId}/credit-policy/reconcile`,
      adminAccess,
      { resolution: "FORCE_INHERIT_DEFAULT" },
    );
    expect(forceZero.status).toBe(200);
    expect(forceZero.data).toMatchObject({
      enterprise_managed: true,
      credit_limit_decimal: "0.000000000000000000",
      credit_sync_status: "SYNCED",
    });

    await setCurrencyDefault("CAD", {
      default_credit_limit_decimal: "0",
      default_wallet_policy: "GIFT_FIRST",
      dry_run: false,
      reason: "Reset CAD default after concurrency and legacy partial test",
    });
  });
}
