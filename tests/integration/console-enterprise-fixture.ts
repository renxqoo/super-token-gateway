import { expect } from "bun:test";
import { adminAccess, h, registerFinanceFixture } from "./console-finance-fixture.ts";

export function registerEnterpriseFixture({ reconcileIntervalMs = 50 } = {}) {
  registerFinanceFixture({
    dbMaxConnections: 2,
    reconcileIntervalMs,
    mail: {
      url: "https://mail.test.invalid/send",
      portalUrl: "https://console.test.invalid",
      from: "notify@test.invalid",
      token: "fixture-only",
      encryptionKey: "39".repeat(32),
    },
  });
}

export type Account = { organization_id: string; billing_account_id: string; status: string };
export const atoms = (cents: number) => (BigInt(cents) * 10n ** 16n).toString();

export async function createEnterprise(email: string, cashCents = 100) {
  const owner = await h.registerUser(email);
  const id = crypto.randomUUID();
  const application = {
    id,
    name: "Enterprise allocation test",
    billing_currency: "USD",
    purpose: "Team model usage",
  };
  const submitted = await h.clientApi(
    "POST",
    "/api/v1/enterprise-applications",
    owner.accessToken,
    application,
  );
  expect(submitted.status).toBe(201);
  expect(submitted.data.status).toBe("PENDING");
  const decision = {
    operation_id: crypto.randomUUID(),
    decision: "APPROVE",
    reason: "Approved customer",
  };
  const path = `/admin/v1/enterprise-applications/${id}/decision`;
  const opened = await h.adminApi<Account>("POST", path, adminAccess, decision);
  expect(opened).toMatchObject({ status: 200, data: { status: "OPEN" } });
  const repeated = await h.adminApi<Account>("POST", path, adminAccess, decision);
  expect(repeated.data).toEqual(opened.data);
  if (cashCents > 0) {
    const funding = await h.adminApi(
      "POST",
      `/admin/v1/finance/billing-accounts/${opened.data.billing_account_id}/topups`,
      adminAccess,
      { external_ref: crypto.randomUUID(), amount_atoms: atoms(cashCents) },
    );
    expect(funding.status).toBe(200);
  }
  return { ...opened.data, owner };
}

export async function inviteMember(
  enterprise: Awaited<ReturnType<typeof createEnterprise>>,
  email: string,
) {
  const user = await h.registerUser(email);
  return inviteExisting(enterprise, user);
}

export async function inviteExisting(
  enterprise: Awaited<ReturnType<typeof createEnterprise>>,
  user: Awaited<ReturnType<typeof h.registerUser>>,
) {
  const email = user.user.email;
  const invitation = await h.clientApi<{ token: string }>(
    "POST",
    `/api/v1/orgs/${enterprise.organization_id}/invitations`,
    enterprise.owner.accessToken,
    { email, role: "DEVELOPER" },
  );
  expect(invitation.status).toBe(201);
  expect(invitation.data.token).toBeUndefined();
  await h.consoleRuntime.deliverMailOnce();
  return { user, path: `/api/v1/invitations/${await latestMailToken(email)}/accept` };
}

export async function latestMailToken(email: string) {
  await h.consoleRuntime.deliverMailOnce();
  const envelope = h.mailedInvitations.findLast((mail) => mail.to.includes(email));
  const url = envelope?.text.split("\n").find((line) => line.startsWith("https://"));
  if (!url) throw new Error("Expected invitation email with a confirmation link");
  const token = new URLSearchParams(new URL(url).hash.slice(1)).get("invitation");
  if (!token) throw new Error("Expected invitation token");
  return token;
}

export async function accept(invite: Awaited<ReturnType<typeof inviteMember>>) {
  const confirmed = await h.clientApi<{ member_id: string }>(
    "POST",
    invite.path,
    invite.user.accessToken,
  );
  expect(confirmed.status).toBe(200);
  return confirmed.data.member_id;
}

export function allocations(enterprise: Account) {
  return `/api/v1/billing-accounts/${enterprise.billing_account_id}/member-allocations`;
}

export function grant(member_id: string, cents: number, expires_at: string | null = null) {
  return {
    operation_id: crypto.randomUUID(),
    member_id,
    amount_atoms: atoms(cents),
    expires_at,
    reason: "Test grant",
  };
}

export async function issueKey(billingAccountId: string, accessToken: string) {
  const result = await h.clientApi<{ key: string }>(
    "POST",
    `/api/v1/billing-accounts/${billingAccountId}/api-keys`,
    accessToken,
    { name: "Enterprise test" },
  );
  expect(result.status).toBe(201);
  return result.data.key;
}

export function inference(key: string, work: string) {
  return fetch(`${h.gatewayPublicUrl}/v1/chat/completions`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${key}`,
      "content-type": "application/json",
      "idempotency-key": work,
    },
    body: JSON.stringify({
      model: "audit-gpt",
      messages: [{ role: "user", content: "Controls" }],
      max_tokens: 100,
    }),
  });
}
