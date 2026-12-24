import { expect, test } from "bun:test";
import { auditBillingConservation, grantCredit, reconcileAsyncTaskRefund } from "@gateway/billing";
import { fastUuidV7 } from "@gateway/db";
import { runAlertsAndMailJob, type MailMessage } from "../../apps/worker/src/index.ts";
import { expectJson } from "./v6-console-test-harness.ts";
import { sendHttp, type V10Fixture } from "./v6-operational-completeness-fixture.ts";

export function registerV10P1P2Tests(getFixture: () => V10Fixture): void {
  test("V10-7: admin wallet grant list & revoke deducts exact remaining atoms with idempotency and 0 drift", async () => {
    const f = getFixture();
    const user = await f.registerClient("v10-grant@example.com", "Grant Org");
    const orgId = user.organization.id;
    const granted = await grantCredit(f.db, f.quotaGuard, {
      organizationId: orgId,
      source: "ADMIN_GRANT",
      amountAtoms: 10_000_000_000n,
      idempotencyKey: `v10-gr-issue:${orgId}`,
    });
    await f.settleOne({
      requestId: fastUuidV7(),
      organizationId: orgId,
      modelId: f.modelId,
      operation: "chat",
      status: "SETTLED",
      customerCurrency: "USD",
      customerCostAtoms: 2_000_000_000n,
      supplierCostUsdAtoms: 1_000_000_000n,
    });

    const listBody = await expectJson<{ items: { id: string; remaining_atoms: string }[] }>(
      await sendHttp(f.adminOrigin, "GET", `/admin/v1/orgs/${orgId}/wallet/grants`, f.adminCookie),
      200,
    );
    expect(listBody.items.find((g) => g.id === granted.grantId)?.remaining_atoms).toBe(
      "8000000000",
    );

    const revoked = await expectJson<{
      applied: boolean;
      revoked_atoms: string;
      available_atoms: string;
    }>(
      await sendHttp(
        f.adminOrigin,
        "POST",
        `/admin/v1/orgs/${orgId}/wallet/grants/${granted.grantId}/revoke`,
        f.adminCookie,
        { reason: "misissued_credit", idempotency_key: "revoke-v10-7-idem" },
      ),
      200,
    );
    expect(revoked.applied).toBe(true);
    expect(revoked.revoked_atoms).toBe("8000000000");
    expect(revoked.available_atoms).toBe("0");
    expect((await f.quotaGuard.inspectOrgState(orgId))?.availAtoms).toBe(0n);

    const replayed = await expectJson<{ applied: boolean; revoked_atoms: string }>(
      await sendHttp(
        f.adminOrigin,
        "POST",
        `/admin/v1/orgs/${orgId}/wallet/grants/${granted.grantId}/revoke`,
        f.adminCookie,
        { reason: "misissued_credit", idempotency_key: "revoke-v10-7-idem" },
      ),
      200,
    );
    expect(replayed.applied).toBe(false);
    expect(replayed.revoked_atoms).toBe("8000000000");

    const secondErr = await expectJson<{ error: { code: string } }>(
      await sendHttp(
        f.adminOrigin,
        "POST",
        `/admin/v1/orgs/${orgId}/wallet/grants/${granted.grantId}/revoke`,
        f.adminCookie,
        { reason: "again", idempotency_key: "revoke-v10-7-idem-2" },
      ),
      409,
    );
    expect(secondErr.error.code).toBe("grant_already_exhausted");

    const conservation = await auditBillingConservation(f.db, f.quotaGuard);
    expect(conservation.ok).toBe(true);
    expect(conservation.violations.length).toBe(0);
  });

  test("V10-8: admin user detail aggregates orgs/sessions and admin password-reset enqueues redacted mail job", async () => {
    const f = getFixture();
    const user = await f.registerClient("v10-udetail@example.com", "Detail User");
    await expectJson(
      await sendHttp(f.clientOrigin, "POST", "/api/v1/orgs", user.cookie, {
        name: "Second Org For Detail",
        settlement_currency: "USD",
      }),
      201,
    );

    const detail = await expectJson<{
      has_password: boolean;
      memberships: { organization_id: string }[];
      active_sessions_count: number;
    }>(
      await sendHttp(f.adminOrigin, "GET", `/admin/v1/users/${user.user.id}/detail`, f.adminCookie),
      200,
    );
    expect(detail.has_password).toBe(true);
    expect(detail.memberships.length).toBe(2);
    expect(detail.active_sessions_count).toBe(1);

    const resetBody = await expectJson<Record<string, unknown>>(
      await sendHttp(
        f.adminOrigin,
        "POST",
        `/admin/v1/users/${user.user.id}/password-reset`,
        f.adminCookie,
        {},
      ),
      202,
    );
    expect(resetBody.reset_token).toBeUndefined();
    expect(resetBody.reset_url).toBeUndefined();
    const mailJobId = String(resetBody.mail_job_id);

    const mailJobs = await expectJson<{
      items: { id: string; payload: Record<string, unknown> }[];
    }>(
      await sendHttp(
        f.adminOrigin,
        "GET",
        "/admin/v1/mail-jobs?template=PASSWORD_RESET",
        f.adminCookie,
      ),
      200,
    );
    expect(mailJobs.items.find((j) => j.id === mailJobId)?.payload.reset_token).toBe("[redacted]");

    const [rawJob] = await f.db<{ reset_token: string }[]>`
      SELECT payload->>'reset_token' AS reset_token FROM public.mail_jobs WHERE id = ${mailJobId}::uuid
    `;
    await expectJson(
      await sendHttp(f.clientOrigin, "POST", "/api/v1/auth/password-reset/confirm", undefined, {
        token: rawJob!.reset_token,
        new_password: "NewAdminTriggered123!",
      }),
      200,
    );
    const [sessLeft] = await f.db<{ cnt: string }[]>`
      SELECT count(*)::text AS cnt FROM public.sessions WHERE user_id = ${user.user.id}::uuid
    `;
    expect(Number(sessLeft?.cnt ?? "0")).toBe(0);

    await expectJson(
      await sendHttp(f.clientOrigin, "POST", "/api/v1/auth/login", undefined, {
        email: user.user.email,
        password: "NewAdminTriggered123!",
      }),
      200,
    );

    await expectJson(
      await sendHttp(f.adminOrigin, "PATCH", `/admin/v1/users/${user.user.id}`, f.adminCookie, {
        disabled: true,
      }),
      200,
    );
    const disabledErr = await expectJson<{ error: { code: string } }>(
      await sendHttp(
        f.adminOrigin,
        "POST",
        `/admin/v1/users/${user.user.id}/password-reset`,
        f.adminCookie,
        {},
      ),
      409,
    );
    expect(disabledErr.error.code).toBe("user_disabled");
  });

  test("V10-9: active email verification sends, scrubs via worker, flips email_verified once", async () => {
    const f = getFixture();
    const user = await f.registerClient("v10-verify@example.com", "Verify User");
    expect(user.user.email_verified).toBe(false);

    const queued = await expectJson<{ accepted: boolean; mail_job_id: string }>(
      await sendHttp(f.clientOrigin, "POST", "/api/v1/auth/verify-email/request", user.cookie, {}),
      202,
    );
    expect(queued.accepted).toBe(true);

    const sentMessages: MailMessage[] = [];
    await runAlertsAndMailJob(f.db, {
      mailSender: async (msg) => {
        sentMessages.push(msg);
      },
    });
    const verifyMsg = sentMessages.find((m) => m.id === queued.mail_job_id);
    expect(verifyMsg).toBeDefined();
    expect(verifyMsg!.template).toBe("EMAIL_VERIFY");
    const rawToken = String(verifyMsg!.payload.verify_token ?? "");
    expect(rawToken.length).toBeGreaterThanOrEqual(16);

    const [scrubbedRow] = await f.db<
      { status: string; verify_token: string | null; verify_url: string | null }[]
    >`
      SELECT status, payload->>'verify_token' AS verify_token, payload->>'verify_url' AS verify_url
      FROM public.mail_jobs
      WHERE id = ${queued.mail_job_id}::uuid
    `;
    expect(scrubbedRow?.status).toBe("SENT");
    expect(scrubbedRow?.verify_token).toBeNull();
    expect(scrubbedRow?.verify_url).toBeNull();

    const confirmed = await expectJson<{ verified: boolean; user_id: string }>(
      await sendHttp(f.clientOrigin, "POST", "/api/v1/auth/verify-email/confirm", undefined, {
        token: rawToken,
      }),
      200,
    );
    expect(confirmed.verified).toBe(true);
    expect(confirmed.user_id).toBe(user.user.id);

    const [uRow] = await f.db<{ email_verified: boolean }[]>`
      SELECT email_verified FROM public.users WHERE id = ${user.user.id}::uuid
    `;
    expect(uRow?.email_verified).toBe(true);

    const replayErr = await expectJson<{ error: { code: string } }>(
      await sendHttp(f.clientOrigin, "POST", "/api/v1/auth/verify-email/confirm", undefined, {
        token: rawToken,
      }),
      400,
    );
    expect(replayErr.error.code).toBe("invalid_verify_token");

    const alreadyErr = await expectJson<{ error: { code: string } }>(
      await sendHttp(f.clientOrigin, "POST", "/api/v1/auth/verify-email/request", user.cookie, {}),
      409,
    );
    expect(alreadyErr.error.code).toBe("email_already_verified");
  });

  test("V10-10: playground presets round-trip via org preferences with MEMBER read-only RBAC", async () => {
    const f = getFixture();
    const owner = await f.registerClient("v10-pg-owner@example.com", "PG Owner");
    const member = await f.registerClient("v10-pg-member@example.com", "PG Member");
    const orgId = (
      await expectJson<{ organization: { id: string } }>(
        await sendHttp(f.clientOrigin, "POST", "/api/v1/orgs", owner.cookie, {
          name: "PG Presets Team",
          settlement_currency: "USD",
        }),
        201,
      )
    ).organization.id;
    await f.db`
      INSERT INTO public.org_members (organization_id, user_id, role)
      VALUES (${orgId}::uuid, ${member.user.id}::uuid, 'MEMBER')
    `;

    const presets = {
      "code-review": {
        protocol: "chat",
        model: f.modelPublicId,
        temperature: "0.2",
        maxTokens: "1024",
      },
      "fast-summary": {
        protocol: "responses",
        model: f.modelPublicId,
        temperature: "0.7",
        maxTokens: "256",
      },
    };
    await expectJson(
      await sendHttp(f.clientOrigin, "PUT", `/api/v1/orgs/${orgId}/preferences`, owner.cookie, {
        default_provider_sort: "default",
        allowed_providers: [],
        ignored_providers: [],
        fallback_models: [],
        zdr_only: false,
        playground_presets: presets,
      }),
      200,
    );

    const memberGet = await expectJson<{
      preferences: { playground_presets: Record<string, unknown> };
    }>(
      await sendHttp(f.clientOrigin, "GET", `/api/v1/orgs/${orgId}/preferences`, member.cookie),
      200,
    );
    expect(Object.keys(memberGet.preferences.playground_presets).sort()).toEqual([
      "code-review",
      "fast-summary",
    ]);

    const memberPut = await sendHttp(
      f.clientOrigin,
      "PUT",
      `/api/v1/orgs/${orgId}/preferences`,
      member.cookie,
      {
        default_provider_sort: "default",
        allowed_providers: [],
        ignored_providers: [],
        fallback_models: [],
        zdr_only: false,
        playground_presets: {},
      },
    );
    expect(memberPut.status).toBe(403);

    await expectJson(
      await sendHttp(f.clientOrigin, "PUT", `/api/v1/orgs/${orgId}/preferences`, owner.cookie, {
        default_provider_sort: "default",
        allowed_providers: [],
        ignored_providers: [],
        fallback_models: [],
        zdr_only: false,
        playground_presets: { "code-review": presets["code-review"] },
      }),
      200,
    );
    const afterDel = await expectJson<{
      preferences: { playground_presets: Record<string, unknown> };
    }>(
      await sendHttp(f.clientOrigin, "GET", `/api/v1/orgs/${orgId}/preferences`, owner.cookie),
      200,
    );
    expect(Object.keys(afterDel.preferences.playground_presets)).toEqual(["code-review"]);
  });

  test("V10-11: client async task cancel enforces MEMBER ownership, commits CANCELLED before upstream cancel, and denies auto-refund", async () => {
    const f = getFixture();
    const owner = await f.registerClient("v10-at-owner@example.com", "AT Owner");
    const memberA = await f.registerClient("v10-at-mema@example.com", "AT Member A");
    const memberB = await f.registerClient("v10-at-memb@example.com", "AT Member B");
    const orgId = (
      await expectJson<{ organization: { id: string } }>(
        await sendHttp(f.clientOrigin, "POST", "/api/v1/orgs", owner.cookie, {
          name: "Async Cancel Team",
          settlement_currency: "USD",
        }),
        201,
      )
    ).organization.id;
    await f.db`
      INSERT INTO public.org_members (organization_id, user_id, role)
      VALUES
        (${orgId}::uuid, ${memberA.user.id}::uuid, 'MEMBER'),
        (${orgId}::uuid, ${memberB.user.id}::uuid, 'MEMBER')
    `;

    await grantCredit(f.db, f.quotaGuard, {
      organizationId: orgId,
      source: "ADMIN_GRANT",
      amountAtoms: 10_000_000_000n,
      idempotencyKey: `v10-at-grant:${orgId}`,
    });
    const keyAId = (
      await expectJson<{ api_key: { id: string } }>(
        await sendHttp(f.clientOrigin, "POST", `/api/v1/orgs/${orgId}/api-keys`, memberA.cookie, {
          name: "mema-key",
        }),
        201,
      )
    ).api_key.id;

    const reqId = fastUuidV7();
    const settledItem = await f.settleOne({
      requestId: reqId,
      organizationId: orgId,
      apiKeyId: keyAId,
      modelId: f.modelId,
      operation: "videos",
      status: "SETTLED",
      customerCurrency: "USD",
      customerCostAtoms: 3_000_000_000n,
      supplierCostUsdAtoms: 1_500_000_000n,
    });

    const activeTaskId = fastUuidV7();
    const doneTaskId = fastUuidV7();
    const upstreamTaskId = `vid_v10_${activeTaskId.slice(0, 8)}`;
    await f.db`
      INSERT INTO public.async_tasks (
        id, request_id, charge_id, organization_id, api_key_id,
        channel_id, channel_key_id, model_public_id, operation,
        upstream_task_id, status
      )
      VALUES
        (
          ${activeTaskId}::uuid, ${reqId}::uuid, ${settledItem.chargeId!}::uuid, ${orgId}::uuid, ${keyAId}::uuid,
          ${f.channelId}::uuid, ${f.channelKeyId}::uuid, ${f.modelPublicId}, 'videos',
          ${upstreamTaskId}, 'PROCESSING'
        ),
        (
          ${doneTaskId}::uuid, ${fastUuidV7()}::uuid, NULL, ${orgId}::uuid, ${keyAId}::uuid,
          ${f.channelId}::uuid, ${f.channelKeyId}::uuid, ${f.modelPublicId}, 'videos',
          'vid_v10_done', 'SUCCEEDED'
        )
    `;

    expect(
      (
        await sendHttp(
          f.clientOrigin,
          "POST",
          `/api/v1/orgs/${orgId}/async-tasks/task_${activeTaskId}/cancel`,
          memberB.cookie,
          {},
        )
      ).status,
    ).toBe(403);

    const cancelled = await expectJson<{
      task: {
        id: string;
        status: string;
        user_cancelled: boolean;
        refund_eligibility: string;
        refund_tx_id: string | null;
      };
    }>(
      await sendHttp(
        f.clientOrigin,
        "POST",
        `/api/v1/orgs/${orgId}/async-tasks/task_${activeTaskId}/cancel`,
        memberA.cookie,
        {},
      ),
      200,
    );
    expect(cancelled.task.id).toBe(`task_${activeTaskId}`);
    expect(cancelled.task.status).toBe("CANCELLED");
    expect(cancelled.task.user_cancelled).toBe(true);
    expect(cancelled.task.refund_eligibility).toBe("DENIED_USER_CANCELLED");
    expect(cancelled.task.refund_tx_id).toBeNull();

    const upstreamEv = f.upstreamCancelEvents.find((e) => e.taskId === upstreamTaskId);
    expect(upstreamEv).toBeDefined();
    expect(upstreamEv!.dbStatusAtCancel).toBe("CANCELLED");
    expect(upstreamEv!.dbUserCancelled).toBe(true);

    const reconciled = await reconcileAsyncTaskRefund(f.db, f.quotaGuard, activeTaskId);
    expect(reconciled?.refundedAtoms ?? 0n).toBe(0n);

    const terminalErr = await expectJson<{ error: { code: string } }>(
      await sendHttp(
        f.clientOrigin,
        "POST",
        `/api/v1/orgs/${orgId}/async-tasks/task_${doneTaskId}/cancel`,
        memberA.cookie,
        {},
      ),
      409,
    );
    expect(terminalErr.error.code).toBe("async_task_not_cancellable");

    const conservation = await auditBillingConservation(f.db, f.quotaGuard);
    expect(conservation.ok).toBe(true);
    expect(conservation.violations.length).toBe(0);
  });

  test("V10-12: org referral provenance & transaction grant_breakdown match exact ledger deltas", async () => {
    const f = getFixture();
    const referrer = await f.registerClient("v10-ref-a@example.com", "Referrer Org A");
    const referee = await f.registerClient(
      "v10-ref-b@example.com",
      "Referee Org B",
      referrer.organization.referral_code,
    );

    const clientOrg = await expectJson<{
      organization: {
        referred_by_org_id: string | null;
        referred_by_org_name: string | null;
        referred_by_org_slug: string | null;
      };
    }>(
      await sendHttp(
        f.clientOrigin,
        "GET",
        `/api/v1/orgs/${referee.organization.id}`,
        referee.cookie,
      ),
      200,
    );
    expect(clientOrg.organization.referred_by_org_id).toBe(referrer.organization.id);
    expect(clientOrg.organization.referred_by_org_name).toBe(referrer.organization.name);
    expect(clientOrg.organization.referred_by_org_slug).toBe(referrer.organization.slug);

    const adminOrg = await expectJson<{
      organization: {
        referred_by_org_id: string | null;
        referred_by_org_name: string | null;
        referred_by_org_slug: string | null;
      };
    }>(
      await sendHttp(
        f.adminOrigin,
        "GET",
        `/admin/v1/orgs/${referee.organization.id}/detail`,
        f.adminCookie,
      ),
      200,
    );
    expect(adminOrg.organization.referred_by_org_id).toBe(referrer.organization.id);
    expect(adminOrg.organization.referred_by_org_name).toBe(referrer.organization.name);
    expect(adminOrg.organization.referred_by_org_slug).toBe(referrer.organization.slug);

    const grant = await grantCredit(f.db, f.quotaGuard, {
      organizationId: referee.organization.id,
      source: "ADMIN_GRANT",
      amountAtoms: 4_000_000_000n,
      idempotencyKey: `v10-ref-grant:${referee.organization.id}`,
    });
    await f.settleOne({
      requestId: fastUuidV7(),
      organizationId: referee.organization.id,
      modelId: f.modelId,
      operation: "chat",
      status: "SETTLED",
      customerCurrency: "USD",
      customerCostAtoms: 1_500_000_000n,
      supplierCostUsdAtoms: 750_000_000n,
    });

    const txs = await expectJson<{
      items: {
        kind: string;
        grant_delta_atoms: string;
        grant_breakdown: { grant_id: string; delta_atoms: string }[];
      }[];
    }>(
      await sendHttp(
        f.clientOrigin,
        "GET",
        `/api/v1/orgs/${referee.organization.id}/transactions`,
        referee.cookie,
      ),
      200,
    );
    const usageTx = txs.items.find((t) => t.kind === "USAGE_BATCH");
    expect(usageTx).toBeDefined();
    expect(usageTx!.grant_breakdown.length).toBeGreaterThan(0);
    const breakdownSum = usageTx!.grant_breakdown.reduce(
      (acc, entry) => acc + BigInt(entry.delta_atoms),
      0n,
    );
    expect(breakdownSum.toString()).toBe(usageTx!.grant_delta_atoms);
    expect(usageTx!.grant_breakdown[0]?.grant_id).toBe(grant.grantId!);
  });
}
