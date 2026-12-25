import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  runAlertsAndMailJob,
  type MailMessage,
} from "../../apps/worker/src/alerts-and-mail-job.ts";
import { expectJson } from "./v6-console-test-harness.ts";
import {
  expectErrCode,
  sendHttp,
  startV14Harness,
  type V14Harness,
} from "./v6-customer-domain-fixture.ts";

let h!: V14Harness;

beforeAll(async () => {
  h = await startV14Harness("onb");
}, 40_000);

afterAll(async () => {
  await h?.stop();
});

describe("V14-4 ~ V14-5: tri-state enterprise onboarding & 20-way concurrent approval idempotency", () => {
  test("V14-4a~4d: tri-state onboarding (APPROVAL / AUTO / ADMIN_ONLY) and personal account immutability", async () => {
    const u = await h.registerUser("v14-4-user@example.com", "Onboarding User", "USD");
    await expectJson(
      await sendHttp(
        h.adminOrigin,
        "POST",
        `/admin/v1/orgs/${u.orgId}/wallet/adjust`,
        h.adminCookie,
        {
          cash_delta_atoms: "20000000000",
          reason: "Top up $20",
          idempotency_key: "v14-4-topup-20",
        },
      ),
      200,
    );
    const kp = await h.createKey(u.orgId, u.cookie, "Personal Key");
    const firstCall = await h.callFixedChat(kp.secretKey);
    expect(firstCall.status).toBe(200);
    await firstCall.arrayBuffer();
    await h.gateway.deps.settlementBatcher.drain();

    const [balBefore] = await h.db<{ cash_atoms: string }[]>`
      SELECT cash_atoms::text FROM public.wallets WHERE organization_id = ${u.orgId}::uuid
    `;
    const [chargesBefore] = await h.db<{ cnt: string }[]>`
      SELECT count(*)::text AS cnt FROM public.usage_charges WHERE organization_id = ${u.orgId}::uuid
    `;
    expect(Number(chargesBefore!.cnt)).toBe(1);

    await expectErrCode(
      await sendHttp(h.clientOrigin, "POST", "/api/v1/orgs", u.cookie, {
        name: "Direct Blocked",
        settlement_currency: "CNY",
      }),
      403,
      "enterprise_approval_required",
    );

    const app1 = await expectJson<{
      application: { id: string; status: string };
      organization: null;
    }>(
      await sendHttp(h.clientOrigin, "POST", "/api/v1/enterprise-applications", u.cookie, {
        company_name: "星辰科技",
        settlement_currency: "CNY",
        tax_id: "91110000STAR",
      }),
      201,
    );
    expect(app1.application.status).toBe("PENDING");
    expect(app1.organization).toBeNull();

    await expectErrCode(
      await sendHttp(h.clientOrigin, "POST", "/api/v1/enterprise-applications", u.cookie, {
        company_name: "  星辰科技 ",
        settlement_currency: "CNY",
      }),
      409,
      "duplicate_pending_application",
    );

    await expectJson(
      await sendHttp(h.clientOrigin, "POST", "/api/v1/enterprise-applications", u.cookie, {
        company_name: "银河科技",
        settlement_currency: "USD",
      }),
      201,
    );
    const app3 = await expectJson<{ application: { id: string } }>(
      await sendHttp(h.clientOrigin, "POST", "/api/v1/enterprise-applications", u.cookie, {
        company_name: "量子科技",
        settlement_currency: "USD",
      }),
      201,
    );
    await expectErrCode(
      await sendHttp(h.clientOrigin, "POST", "/api/v1/enterprise-applications", u.cookie, {
        company_name: "超限科技",
        settlement_currency: "USD",
      }),
      429,
      "too_many_pending_applications",
    );

    const cancelled = await expectJson<{ application: { status: string } }>(
      await sendHttp(
        h.clientOrigin,
        "POST",
        `/api/v1/enterprise-applications/${app3.application.id}/cancel`,
        u.cookie,
        {},
      ),
      200,
    );
    expect(cancelled.application.status).toBe("CANCELLED");

    await expectJson(
      await sendHttp(h.clientOrigin, "POST", "/api/v1/enterprise-applications", u.cookie, {
        company_name: "超限科技",
        settlement_currency: "USD",
      }),
      201,
    );
    const [pendingCnt] = await h.db<{ cnt: string }[]>`
      SELECT count(*)::text AS cnt FROM public.enterprise_applications
      WHERE applicant_user_id = ${u.userId}::uuid AND status = 'PENDING'
    `;
    expect(Number(pendingCnt!.cnt)).toBe(3);

    await expectJson(
      await sendHttp(h.adminOrigin, "PATCH", "/admin/v1/settings", h.adminCookie, {
        enterprise_onboarding_mode: "AUTO",
      }),
      200,
    );
    const autoApp = await expectJson<{
      application: { status: string };
      organization: { id: string; kind: string; is_internal: boolean; settlement_currency: string };
    }>(
      await sendHttp(h.clientOrigin, "POST", "/api/v1/enterprise-applications", u.cookie, {
        company_name: "极光智能",
        settlement_currency: "POINTS",
        legal_name: "极光智能有限公司",
        tax_id: "91310000AURORA",
      }),
      201,
    );
    expect(autoApp.application.status).toBe("APPROVED");
    expect(autoApp.organization.kind).toBe("TEAM");
    expect(autoApp.organization.is_internal).toBe(false);
    expect(autoApp.organization.settlement_currency).toBe("POINTS");
    const [bpRow] = await h.db<{ legal_name: string; tax_id: string }[]>`
      SELECT legal_name, tax_id FROM public.org_billing_profiles
      WHERE organization_id = ${autoApp.organization.id}::uuid
    `;
    expect(bpRow).toEqual({ legal_name: "极光智能有限公司", tax_id: "91310000AURORA" });

    const directTeam = await expectJson<{
      organization: { kind: string; settlement_currency: string };
    }>(
      await sendHttp(h.clientOrigin, "POST", "/api/v1/orgs", u.cookie, {
        name: "直通团队",
        settlement_currency: "CNY",
      }),
      201,
    );
    expect(directTeam.organization.kind).toBe("TEAM");
    expect(directTeam.organization.settlement_currency).toBe("CNY");

    await expectJson(
      await sendHttp(h.adminOrigin, "PATCH", "/admin/v1/settings", h.adminCookie, {
        enterprise_onboarding_mode: "ADMIN_ONLY",
      }),
      200,
    );
    await expectErrCode(
      await sendHttp(h.clientOrigin, "POST", "/api/v1/orgs", u.cookie, {
        name: "Locked Team",
        settlement_currency: "USD",
      }),
      403,
      "enterprise_self_service_disabled",
    );
    await expectErrCode(
      await sendHttp(h.clientOrigin, "POST", "/api/v1/enterprise-applications", u.cookie, {
        company_name: "Locked App",
        settlement_currency: "USD",
      }),
      403,
      "enterprise_self_service_disabled",
    );
    const adminCreated = await expectJson<{
      organization: { kind: string; is_internal: boolean };
    }>(
      await sendHttp(h.adminOrigin, "POST", "/admin/v1/orgs", h.adminCookie, {
        name: "大客户企业",
        settlement_currency: "USD",
        owner_email: "v14-4-user@example.com",
      }),
      201,
    );
    expect(adminCreated.organization.kind).toBe("TEAM");
    expect(adminCreated.organization.is_internal).toBe(false);

    const [orgPAfter] = await h.db<{ kind: string; settlement_currency: string }[]>`
      SELECT kind, settlement_currency FROM public.organizations WHERE id = ${u.orgId}::uuid
    `;
    const [balAfter] = await h.db<{ cash_atoms: string }[]>`
      SELECT cash_atoms::text FROM public.wallets WHERE organization_id = ${u.orgId}::uuid
    `;
    const [chargesAfter] = await h.db<{ cnt: string }[]>`
      SELECT count(*)::text AS cnt FROM public.usage_charges WHERE organization_id = ${u.orgId}::uuid
    `;
    expect(orgPAfter).toEqual({ kind: "PERSONAL", settlement_currency: "USD" });
    expect(BigInt(balAfter!.cash_atoms) - BigInt(balBefore!.cash_atoms)).toBe(0n);
    expect(chargesAfter!.cnt).toBe(chargesBefore!.cnt);

    const secondCall = await h.callFixedChat(kp.secretKey);
    expect(secondCall.status).toBe(200);
    await secondCall.arrayBuffer();
    await h.assertCleanConservation();
  });

  test("V14-5a~5b: 20-way concurrent approve idempotency with initial grant, and reject validation/resubmit loop", async () => {
    await expectJson(
      await sendHttp(h.adminOrigin, "PATCH", "/admin/v1/settings", h.adminCookie, {
        enterprise_onboarding_mode: "APPROVAL",
      }),
      200,
    );
    const u = await h.registerUser("v14-5-user@example.com", "Approval User", "USD");
    const appA = await expectJson<{ application: { id: string } }>(
      await sendHttp(h.clientOrigin, "POST", "/api/v1/enterprise-applications", u.cookie, {
        company_name: "甲骨科技",
        settlement_currency: "POINTS",
        legal_name: "甲骨科技有限公司",
        tax_id: "91110000ORACLE",
      }),
      201,
    );
    const appB = await expectJson<{ application: { id: string } }>(
      await sendHttp(h.clientOrigin, "POST", "/api/v1/enterprise-applications", u.cookie, {
        company_name: "乙木科技",
        settlement_currency: "USD",
      }),
      201,
    );

    const beforeActions = await expectJson<{
      counts: { pending_enterprise_applications: number };
    }>(await sendHttp(h.adminOrigin, "GET", "/admin/v1/overview/action-items", h.adminCookie), 200);

    const approveResults = await Promise.all(
      Array.from({ length: 20 }, () =>
        sendHttp(
          h.adminOrigin,
          "POST",
          `/admin/v1/enterprise-applications/${appA.application.id}/approve`,
          h.adminCookie,
          {
            customer_group_id: "ent-vip",
            rpm_limit: 120,
            initial_grant_atoms: "50000000",
            review_note: "approved",
          },
        ),
      ),
    );
    const okResponses = approveResults.filter((r) => r.status === 200);
    const conflictResponses = approveResults.filter((r) => r.status === 409);
    expect(okResponses).toHaveLength(1);
    expect(conflictResponses).toHaveLength(19);
    for (const cr of conflictResponses) {
      const b = (await cr.json()) as { error: { code: string } };
      expect(b.error.code).toBe("application_already_processed");
    }

    const okBody = (await okResponses[0]!.json()) as {
      application: { status: string; created_organization_id: string };
      organization: {
        id: string;
        kind: string;
        is_internal: boolean;
        customer_group_id: string;
        rpm_limit: number;
      };
    };
    const createdOrgId = okBody.organization.id;
    expect(okBody.application.status).toBe("APPROVED");
    expect(okBody.organization.kind).toBe("TEAM");
    expect(okBody.organization.is_internal).toBe(false);
    expect(okBody.organization.customer_group_id).toBe("ent-vip");
    expect(okBody.organization.rpm_limit).toBe(120);

    const [orgCnt, bpCnt, grantRows, auditCnt] = await Promise.all([
      h.db<{ cnt: string }[]>`
        SELECT count(*)::text AS cnt FROM public.organizations WHERE name = '甲骨科技'
      `,
      h.db<{ cnt: string }[]>`
        SELECT count(*)::text AS cnt FROM public.org_billing_profiles
        WHERE organization_id = ${createdOrgId}::uuid
      `,
      h.db<{ source: string; initial_atoms: string }[]>`
        SELECT source, initial_atoms::text FROM public.wallet_grants
        WHERE organization_id = ${createdOrgId}::uuid
      `,
      h.db<{ cnt: string }[]>`
        SELECT count(*)::text AS cnt FROM public.admin_audit_logs
        WHERE action = 'enterprise_application.approve'
          AND target_id = ${appA.application.id}
      `,
    ]);
    expect(Number(orgCnt[0]!.cnt)).toBe(1);
    expect(Number(bpCnt[0]!.cnt)).toBe(1);
    expect(grantRows).toHaveLength(1);
    expect(grantRows[0]).toEqual({ source: "ADMIN_GRANT", initial_atoms: "50000000" });
    expect(Number(auditCnt[0]!.cnt)).toBe(1);

    const afterActions = await expectJson<{
      counts: { pending_enterprise_applications: number };
    }>(await sendHttp(h.adminOrigin, "GET", "/admin/v1/overview/action-items", h.adminCookie), 200);
    expect(afterActions.counts.pending_enterprise_applications).toBe(
      beforeActions.counts.pending_enterprise_applications - 1,
    );

    await expectErrCode(
      await sendHttp(
        h.adminOrigin,
        "POST",
        `/admin/v1/enterprise-applications/${appB.application.id}/reject`,
        h.adminCookie,
        {},
      ),
      400,
      "validation_error",
    );

    const orgsBeforeReject = await h.db<{ cnt: string }[]>`
      SELECT count(*)::text AS cnt FROM public.organizations
    `;
    const rejRes = await expectJson<{
      application: { status: string; created_organization_id: string | null };
    }>(
      await sendHttp(
        h.adminOrigin,
        "POST",
        `/admin/v1/enterprise-applications/${appB.application.id}/reject`,
        h.adminCookie,
        { review_note: "缺少资质证明" },
      ),
      200,
    );
    expect(rejRes.application.status).toBe("REJECTED");
    expect(rejRes.application.created_organization_id).toBeNull();
    const [orgsAfterReject, rejAuditCnt] = await Promise.all([
      h.db<{ cnt: string }[]>`SELECT count(*)::text AS cnt FROM public.organizations`,
      h.db<{ cnt: string }[]>`
        SELECT count(*)::text AS cnt FROM public.admin_audit_logs
        WHERE action = 'enterprise_application.reject' AND target_id = ${appB.application.id}
      `,
    ]);
    expect(orgsAfterReject[0]!.cnt).toBe(orgsBeforeReject[0]!.cnt);
    expect(Number(rejAuditCnt[0]!.cnt)).toBe(1);

    await expectErrCode(
      await sendHttp(
        h.adminOrigin,
        "POST",
        `/admin/v1/enterprise-applications/${appB.application.id}/approve`,
        h.adminCookie,
        {},
      ),
      409,
      "application_already_processed",
    );
    await expectErrCode(
      await sendHttp(
        h.adminOrigin,
        "POST",
        `/admin/v1/enterprise-applications/${appB.application.id}/reject`,
        h.adminCookie,
        { review_note: "second" },
      ),
      409,
      "application_already_processed",
    );

    const resubmit = await expectJson<{ application: { status: string } }>(
      await sendHttp(h.clientOrigin, "POST", "/api/v1/enterprise-applications", u.cookie, {
        company_name: "乙木科技",
        settlement_currency: "USD",
      }),
      201,
    );
    expect(resubmit.application.status).toBe("PENDING");
    await h.assertCleanConservation();
  });

  test("Admin unified create customer supports PERSONAL and TEAM with new or existing external user", async () => {
    const personalRes = await expectJson<{
      organization: {
        id: string;
        kind: string;
        is_internal: boolean;
        settlement_currency: string;
        owner_email: string;
      };
      owner_created: boolean;
      owner_user: { id: string; email: string; role: string };
    }>(
      await sendHttp(h.adminOrigin, "POST", "/admin/v1/orgs", h.adminCookie, {
        kind: "PERSONAL",
        name: "李明个人账户",
        settlement_currency: "CNY",
        owner_email: "liming-personal@example.com",
        owner_name: "李明",
        owner_password: "LiMingPassword123!",
      }),
      201,
    );
    expect(personalRes.organization.kind).toBe("PERSONAL");
    expect(personalRes.organization.is_internal).toBe(false);
    expect(personalRes.organization.settlement_currency).toBe("CNY");
    expect(personalRes.owner_created).toBe(true);
    expect(personalRes.owner_user.role).toBe("USER");

    const clientLogin = await sendHttp(h.clientOrigin, "POST", "/api/v1/auth/login", null, {
      email: "liming-personal@example.com",
      password: "LiMingPassword123!",
    });
    expect(clientLogin.status).toBe(200);
    await clientLogin.arrayBuffer();

    await expectErrCode(
      await sendHttp(h.adminOrigin, "POST", "/admin/v1/orgs", h.adminCookie, {
        kind: "PERSONAL",
        name: "李明第二个个人账户",
        settlement_currency: "USD",
        owner_user_id: personalRes.owner_user.id,
      }),
      409,
      "personal_org_already_exists",
    );

    await expectErrCode(
      await sendHttp(h.adminOrigin, "POST", "/admin/v1/orgs", h.adminCookie, {
        kind: "TEAM",
        name: "重复邮箱企业",
        settlement_currency: "USD",
        owner_email: "liming-personal@example.com",
        owner_password: "OtherPassword123!",
      }),
      409,
      "email_already_registered",
    );

    const newTeamRes = await expectJson<{
      organization: { id: string; kind: string; is_internal: boolean };
      owner_created: boolean;
      owner_user: { id: string; role: string };
    }>(
      await sendHttp(h.adminOrigin, "POST", "/admin/v1/orgs", h.adminCookie, {
        kind: "TEAM",
        name: "星河智能企业",
        settlement_currency: "POINTS",
        owner_email: "cto-star@example.com",
        owner_name: "星河 CTO",
        owner_password: "StarCtoPassword123!",
        customer_group_id: "ent-direct",
      }),
      201,
    );
    expect(newTeamRes.organization.kind).toBe("TEAM");
    expect(newTeamRes.organization.is_internal).toBe(false);
    expect(newTeamRes.owner_created).toBe(true);
    expect(newTeamRes.owner_user.role).toBe("USER");

    const actRes = await expectJson<{
      organization: { id: string; kind: string; is_internal: boolean };
      owner_created: boolean;
      owner_user: { id: string; email: string; role: string };
      activation: { mail_job_id: string; expires_at: string; activation_url: string };
    }>(
      await sendHttp(h.adminOrigin, "POST", "/admin/v1/orgs", h.adminCookie, {
        kind: "PERSONAL",
        name: "邮箱激活个人账户",
        settlement_currency: "USD",
        owner_email: "activate-me@example.com",
        owner_name: "激活客户",
        send_activation_email: true,
      }),
      201,
    );
    expect(actRes.organization.kind).toBe("PERSONAL");
    expect(actRes.organization.is_internal).toBe(false);
    expect(actRes.owner_created).toBe(true);
    expect(actRes.activation.activation_url).toContain("/reset-password?token=");
    expect(actRes.activation.activation_url).toContain("mode=activate");

    const [preActUser] = await h.db<{ email_verified: boolean; password_hash: string | null }[]>`
      SELECT email_verified, password_hash FROM public.users WHERE id = ${actRes.owner_user.id}::uuid
    `;
    expect(preActUser).toEqual({ email_verified: false, password_hash: null });

    const preLogin = await sendHttp(h.clientOrigin, "POST", "/api/v1/auth/login", null, {
      email: "activate-me@example.com",
      password: "AnyPassword123!",
    });
    expect(preLogin.status).toBe(401);
    await preLogin.arrayBuffer();

    const adminJobs = await expectJson<{
      items: { id: string; payload: Record<string, unknown> }[];
    }>(await sendHttp(h.adminOrigin, "GET", "/admin/v1/mail-jobs?limit=50", h.adminCookie), 200);
    const queuedJob = adminJobs.items.find((j) => j.id === actRes.activation.mail_job_id);
    expect(queuedJob).toBeDefined();
    expect(queuedJob!.payload.reset_token).toBe("[redacted]");
    expect(queuedJob!.payload.reset_url).toBe("[redacted]");

    const sentMessages: MailMessage[] = [];
    const mailOutcome = await runAlertsAndMailJob(h.db, {
      mailSender: async (msg) => {
        sentMessages.push(msg);
      },
    });
    expect(mailOutcome.mailJobsSent).toBeGreaterThanOrEqual(1);
    const actMail = sentMessages.find((m) => m.to === "activate-me@example.com");
    expect(actMail).toBeDefined();
    expect(actMail!.subject).toContain("邮箱激活个人账户");
    expect(actMail!.text).toContain("Activation link:");

    const parsedActUrl = new URL(actRes.activation.activation_url);
    const actToken = parsedActUrl.searchParams.get("token")!;
    expect(actToken.length).toBeGreaterThan(20);

    const confirmRes = await expectJson<{ reset: boolean }>(
      await sendHttp(h.clientOrigin, "POST", "/api/v1/auth/password-reset/confirm", null, {
        token: actToken,
        new_password: "ActivatedPass123!",
      }),
      200,
    );
    expect(confirmRes.reset).toBe(true);

    const [postActUser] = await h.db<{ email_verified: boolean; password_hash: string | null }[]>`
      SELECT email_verified, password_hash FROM public.users WHERE id = ${actRes.owner_user.id}::uuid
    `;
    expect(postActUser!.email_verified).toBe(true);
    expect(postActUser!.password_hash).not.toBeNull();

    await expectErrCode(
      await sendHttp(h.clientOrigin, "POST", "/api/v1/auth/password-reset/confirm", null, {
        token: actToken,
        new_password: "SecondPass123!",
      }),
      400,
      "invalid_reset_token",
    );

    const postLogin = await sendHttp(h.clientOrigin, "POST", "/api/v1/auth/login", null, {
      email: "activate-me@example.com",
      password: "ActivatedPass123!",
    });
    expect(postLogin.status).toBe(200);
    await postLogin.arrayBuffer();

    await h.assertCleanConservation();
  });
});
