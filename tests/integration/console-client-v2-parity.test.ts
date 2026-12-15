import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "bun:test";
import { createConsoleTestHarness } from "./helpers/console-harness.ts";

test("system settings CRUD, encryption, masking, anti-lockout, live /meta, self-service auth, invoices, support, and API key filters work end-to-end", async () => {
  const storageDir = await mkdtemp(join(tmpdir(), "stg-con-parity-"));
  const h = await createConsoleTestHarness({ enableWorker: false });
  try {
    const admin = await h.bootstrapAdmin();

    const listRes = await h.adminApi<{ items: Array<{ namespace: string; key: string }> }>(
      "GET",
      "/admin/v1/system-settings",
      admin.accessToken,
    );
    expect(listRes.status).toBe(200);
    expect(listRes.data.items.length).toBeGreaterThanOrEqual(9);

    const lockout = await h.adminApi(
      "PUT",
      "/admin/v1/system-settings/auth/policy",
      admin.accessToken,
      {
        enabled: true,
        config: {
          password_login_enabled: false,
          public_registration_mode: "open",
          password_reset_enabled: true,
          auto_link_verified_email: false,
        },
        expected_version: 0,
      },
    );
    expect(lockout.status).toBe(400);

    const openAuth = await h.adminApi<{ version: number }>(
      "PUT",
      "/admin/v1/system-settings/auth/policy",
      admin.accessToken,
      {
        enabled: true,
        config: {
          password_login_enabled: true,
          public_registration_mode: "open",
          password_reset_enabled: true,
          auto_link_verified_email: true,
        },
        expected_version: 0,
      },
    );
    expect(openAuth.status).toBe(200);
    expect(openAuth.data.version).toBe(1);

    const staleSave = await h.adminApi(
      "PUT",
      "/admin/v1/system-settings/auth/policy",
      admin.accessToken,
      {
        enabled: true,
        config: { password_login_enabled: true, public_registration_mode: "closed" },
        expected_version: 0,
      },
    );
    expect(staleSave.status).toBe(409);

    const ghSave = await h.adminApi<{
      enabled: boolean;
      secrets: Record<string, { configured: boolean; masked: string }>;
    }>("PUT", "/admin/v1/system-settings/oauth/github", admin.accessToken, {
      enabled: true,
      config: { client_id: "gh-client-123", allow_sign_up: true, scopes: "read:user user:email" },
      secrets: { client_secret: "gh_super_secret_value_9999" },
      expected_version: 0,
    });
    expect(ghSave.status).toBe(200);
    expect(ghSave.data.enabled).toBe(true);
    expect(ghSave.data.secrets.client_secret?.configured).toBe(true);
    expect(ghSave.data.secrets.client_secret?.masked).not.toContain("gh_super_secret_value_9999");

    const stripeSave = await h.adminApi(
      "PUT",
      "/admin/v1/system-settings/payment/stripe",
      admin.accessToken,
      {
        enabled: true,
        config: {
          mode: "test",
          publishable_key: "pk_test_abc",
          methods: {
            card: true,
            wechat_pay: true,
            alipay: false,
            google_pay: false,
            apple_pay: false,
            paypal: false,
          },
          currencies: ["USD"],
          min_amount_minor: 500,
          max_amount_minor: 100_000,
          step_minor: 100,
          fee_mode: "customer_pays",
          fee_bps: 250,
          fixed_fee_minor: 30,
        },
        secrets: {
          secret_key: "sk_test_secret_123456",
          webhook_secret: "whsec_secret_123456",
        },
        expected_version: 0,
      },
    );
    expect(stripeSave.status).toBe(200);

    const storageSave = await h.adminApi(
      "PUT",
      "/admin/v1/system-settings/storage/object",
      admin.accessToken,
      {
        enabled: true,
        config: { driver: "local", local_dir: storageDir },
        expected_version: 0,
      },
    );
    expect(storageSave.status).toBe(200);

    const metaRes = await h.clientApi<{
      registration_enabled: boolean;
      auth: { oauth_providers: Array<{ id: string }> };
      billing: { recharge_enabled: boolean };
    }>("GET", "/api/v1/meta");
    expect(metaRes.status).toBe(200);
    expect(metaRes.data.registration_enabled).toBe(true);
    expect(metaRes.data.auth.oauth_providers.map((p) => p.id)).toEqual(["github"]);
    expect(metaRes.data.billing.recharge_enabled).toBe(true);

    const openReg = await h.clientApi<{
      access_token: string;
      user: { id: string; email: string; display_name: string };
      default_org_id: string;
      default_billing_account_id: string;
    }>("POST", "/api/v1/auth/register", undefined, {
      email: "selfserve@example.com",
      password: "Password123!",
      display_name: "Self Serve User",
    });
    expect(openReg.status).toBe(201);
    const token = openReg.data.access_token;
    const orgId = openReg.data.default_org_id;
    const billingAccountId = openReg.data.default_billing_account_id;

    const capsRes = await h.clientApi<{ methods: Array<{ id: string }> }>(
      "GET",
      "/api/v1/billing/payment-capabilities",
      token,
    );
    expect(capsRes.status).toBe(200);
    expect(capsRes.data.methods.map((m) => m.id)).toEqual(["card", "wechat_pay"]);

    const previewRes = await h.clientApi<{ fee_minor: number; checkout_amount_minor: number }>(
      "GET",
      "/api/v1/billing/preview?provider=stripe&method=card&amount_minor=10000&currency=USD",
      token,
    );
    expect(previewRes.status).toBe(200);
    expect(previewRes.data.fee_minor).toBe(280);
    expect(previewRes.data.checkout_amount_minor).toBe(10_280);

    const patchMe = await h.clientApi<{ user: { display_name: string } }>(
      "PATCH",
      "/api/v1/auth/me",
      token,
      { display_name: "Updated Name" },
    );
    expect(patchMe.status).toBe(200);
    expect(patchMe.data.user.display_name).toBe("Updated Name");

    const createKey = await h.clientApi<{ id: string }>(
      "POST",
      `/api/v1/billing-accounts/${billingAccountId}/api-keys`,
      token,
      { name: "gpt-only-key" },
    );
    expect(createKey.status).toBe(201);

    const filteredKeys = await h.clientApi<{ items: Array<{ id: string; spent_atoms?: string }> }>(
      "GET",
      `/api/v1/billing-accounts/${billingAccountId}/api-keys?status=active&model=gpt-4o&include_spend=true`,
      token,
    );
    expect(filteredKeys.status).toBe(200);
    expect(filteredKeys.data.items.some((k) => k.id === createKey.data.id)).toBe(true);

    const missKeys = await h.clientApi<{ items: Array<{ id: string }> }>(
      "GET",
      `/api/v1/billing-accounts/${billingAccountId}/api-keys?status=revoked`,
      token,
    );
    expect(missKeys.status).toBe(200);
    expect(missKeys.data.items.length).toBe(0);

    const invoiceCreate = await h.clientApi<{ id: string; status: string }>(
      "POST",
      `/api/v1/orgs/${orgId}/invoices`,
      token,
      {
        billing_account_id: billingAccountId,
        legal_name: "Acme AI Inc.",
        tax_id: "US-99-1234567",
        billing_email: "billing@acme.test",
        amount_minor: 5000,
        currency: "USD",
        idempotency_key: "inv-req-1",
      },
    );
    expect(invoiceCreate.status).toBe(201);
    expect(invoiceCreate.data.status).toBe("PENDING");

    const adminIssue = await h.adminApi<{ status: string; invoice_number: string }>(
      "PATCH",
      `/admin/v1/invoices/${invoiceCreate.data.id}`,
      admin.accessToken,
      { status: "ISSUED", invoice_number: "INV-2026-0001" },
    );
    expect(adminIssue.status).toBe(200);
    expect(adminIssue.data.status).toBe("ISSUED");

    const syntheticSecret = ["sk", "live", "1234567890abcdef12345678"].join("_");
    const secretLeak = await h.clientApi("POST", "/api/v1/support/tickets", token, {
      subject: "Key issue",
      category: "technical",
      body: `Here is my key ${syntheticSecret}`,
    });
    expect(secretLeak.status).toBe(400);

    const form = new FormData();
    form.append("file", new File(["diagnostic log line"], "diag.txt", { type: "text/plain" }));
    const uploadRes = await fetch(`${h.clientUrl}/api/v1/support/attachments`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      body: form,
    });
    expect(uploadRes.status).toBe(201);
    const uploaded = (await uploadRes.json()) as { id: string };

    const ticketRes = await h.clientApi<{ ticket: { id: string; version: number } }>(
      "POST",
      "/api/v1/support/tickets",
      token,
      {
        subject: "Need billing help",
        category: "billing",
        body: "Please check my recent invoice",
        attachment_ids: [uploaded.id],
      },
    );
    expect(ticketRes.status).toBe(201);
    const ticketId = ticketRes.data.ticket.id;

    const staleTicketStatus = await h.clientApi(
      "PATCH",
      `/api/v1/support/tickets/${ticketId}/status`,
      token,
      { status: "closed", version: 99 },
    );
    expect(staleTicketStatus.status).toBe(409);

    const adminReply = await h.adminApi(
      "POST",
      `/admin/v1/support/tickets/${ticketId}/messages`,
      admin.accessToken,
      { body: "Your invoice INV-2026-0001 is now issued." },
    );
    expect(adminReply.status).toBe(201);

    const detailRes = await h.clientApi<{ status: string }>(
      "GET",
      `/api/v1/support/tickets/${ticketId}`,
      token,
    );
    expect(detailRes.status).toBe(200);
    expect(detailRes.data.status).toBe("pending_customer");

    const messagesRes = await h.clientApi<{
      items: Array<{ author_role: string; attachments: Array<{ id: string }> }>;
    }>("GET", `/api/v1/support/tickets/${ticketId}/messages`, token);
    expect(messagesRes.status).toBe(200);
    expect(messagesRes.data.items.length).toBe(2);
    expect(messagesRes.data.items[0]?.attachments.length).toBe(1);

    const attDl = await fetch(`${h.clientUrl}/api/v1/support/attachments/${uploaded.id}/content`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(attDl.status).toBe(200);
    expect(await attDl.text()).toBe("diagnostic log line");
  } finally {
    await h.close();
    await rm(storageDir, { recursive: true, force: true });
  }
});
