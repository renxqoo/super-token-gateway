import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { runUsageMonitorEvaluation } from "@gateway/billing";
import { NIL_UUID, fastUuidV7 } from "@gateway/db";
import {
  runAlertsAndMailJob,
  signAlertPayload,
  type MailMessage,
} from "../../apps/worker/src/index.ts";
import {
  ALERT_SIGNING_SECRET,
  createAlertsPrefsMonitorFixture,
  sendHttp,
  type AlertsPrefsMonitorFixture,
} from "./v6-alerts-prefs-fixture.ts";
import { expectJson, extractCookie } from "./v6-console-test-harness.ts";

let f!: AlertsPrefsMonitorFixture;

beforeAll(async () => {
  f = await createAlertsPrefsMonitorFixture();
});

afterAll(async () => {
  await f?.stop();
});

describe("T8.1 Routing Preferences, Alerts, Usage Monitor & Account Security (V7-4, V8-1..V8-4)", () => {
  test("V7-4: org routing preferences enforce ignored_providers (0/100), zdr_only (0/100 non-ZDR & 20/20 503), and request provider.order override (50/50)", async () => {
    const putIgnore = await expectJson<{
      preferences: { ignored_providers: string[]; zdr_only: boolean };
    }>(
      await sendHttp(
        f.strictClientOrigin,
        "PUT",
        `/api/v1/orgs/${f.orgId}/preferences`,
        f.ownerCookie,
        {
          default_provider_sort: "default",
          ignored_providers: ["ch-a"],
          allowed_providers: [],
          fallback_models: [],
          zdr_only: false,
        },
      ),
      200,
    );
    expect(putIgnore.preferences.ignored_providers).toEqual(["ch-a"]);
    await f.gateway.deps.snapshotStore.reload();

    f.resetChannelHits();
    for (let i = 0; i < 100; i++) {
      const res = await fetch(`${f.gatewayOrigin}/v1/chat/completions`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${f.orgRawKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model: "pref-dual",
          messages: [{ role: "user", content: `ignore-${i}` }],
        }),
      });
      expect(res.status).toBe(200);
      await res.arrayBuffer();
    }
    expect(f.chAHits()).toBe(0);
    expect(f.chBHits()).toBe(100);

    await expectJson(
      await sendHttp(
        f.strictClientOrigin,
        "PUT",
        `/api/v1/orgs/${f.orgId}/preferences`,
        f.ownerCookie,
        {
          default_provider_sort: "default",
          ignored_providers: [],
          allowed_providers: [],
          fallback_models: [],
          zdr_only: true,
        },
      ),
      200,
    );
    await f.gateway.deps.snapshotStore.reload();

    f.resetChannelHits();
    for (let i = 0; i < 100; i++) {
      const res = await fetch(`${f.gatewayOrigin}/v1/chat/completions`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${f.orgRawKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model: "pref-dual",
          messages: [{ role: "user", content: `zdr-${i}` }],
        }),
      });
      expect(res.status).toBe(200);
      await res.arrayBuffer();
    }
    expect(f.chAHits()).toBe(0);
    expect(f.chBHits()).toBe(100);

    for (let i = 0; i < 20; i++) {
      const res = await fetch(`${f.gatewayOrigin}/v1/chat/completions`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${f.orgRawKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model: "pref-non-zdr-only",
          messages: [{ role: "user", content: `non-zdr-${i}` }],
        }),
      });
      expect(res.status).toBe(503);
      await res.arrayBuffer();
    }

    await expectJson(
      await sendHttp(
        f.strictClientOrigin,
        "PUT",
        `/api/v1/orgs/${f.orgId}/preferences`,
        f.ownerCookie,
        {
          default_provider_sort: "price",
          ignored_providers: [],
          allowed_providers: [],
          fallback_models: [],
          zdr_only: false,
        },
      ),
      200,
    );
    await f.gateway.deps.snapshotStore.reload();

    f.resetChannelHits();
    for (let i = 0; i < 50; i++) {
      const res = await fetch(`${f.gatewayOrigin}/v1/chat/completions`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${f.orgRawKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model: "pref-dual",
          provider: { order: ["ch-b", "ch-a"] },
          messages: [{ role: "user", content: `override-${i}` }],
        }),
      });
      expect(res.status).toBe(200);
      await res.arrayBuffer();
    }
    expect(f.chAHits()).toBe(0);
    expect(f.chBHits()).toBe(50);

    const getPrefs = await expectJson<{ preferences: { default_provider_sort: string } }>(
      await sendHttp(
        f.strictClientOrigin,
        "GET",
        `/api/v1/orgs/${f.orgId}/preferences`,
        f.ownerCookie,
      ),
      200,
    );
    expect(getPrefs.preferences.default_provider_sort).toBe("price");
  });

  test("V8-1: LOW_BALANCE alert fires exact 1 signed webhook + 1 mail at CNY 4.99 and suppresses 10 deductions within cooldown", async () => {
    const [walletNow] = await f.db<{ cash_atoms: string }[]>`
      SELECT cash_atoms::text FROM public.wallets WHERE organization_id = ${f.orgId}::uuid
    `;
    const curCash = BigInt(walletNow!.cash_atoms);
    const deltaTo10 = 10_000_000_000n - curCash;
    if (deltaTo10 !== 0n) {
      await expectJson(
        await sendHttp(
          f.adminOrigin,
          "POST",
          `/admin/v1/orgs/${f.orgId}/wallet/adjust`,
          f.adminCookie,
          {
            cash_delta_atoms: deltaTo10.toString(),
            reason: "Reset org to exact CNY 10.00",
            idempotency_key: "v8-1-reset-10cny",
          },
        ),
        200,
      );
    }

    const created = await expectJson<{ alert_rule: { id: string } }>(
      await sendHttp(f.devClientOrigin, "POST", `/api/v1/orgs/${f.orgId}/alerts`, f.ownerCookie, {
        kind: "LOW_BALANCE",
        threshold_atoms: "5000000000",
        webhook_url: f.webhookUrl,
        notify_email: "Alerts@Example.com",
        cooldown_seconds: 3600,
        enabled: true,
      }),
      201,
    );
    const ruleId = created.alert_rule.id;

    f.receivedWebhooks.length = 0;
    f.setWebhookStatus(200);
    const sentMails: MailMessage[] = [];
    const mailSender = async (msg: MailMessage) => {
      sentMails.push(msg);
    };

    const t0 = Date.UTC(2026, 11, 22, 10, 0, 0);
    const beforeDrop = await runAlertsAndMailJob(f.db, {
      nowMs: t0,
      allowPrivateWebhooks: true,
      webhookSigningSecret: ALERT_SIGNING_SECRET,
      mailSender,
    });
    expect(beforeDrop.rulesTriggered).toBe(0);
    expect(f.receivedWebhooks.length).toBe(0);

    await expectJson(
      await sendHttp(
        f.adminOrigin,
        "POST",
        `/admin/v1/orgs/${f.orgId}/wallet/adjust`,
        f.adminCookie,
        {
          cash_delta_atoms: "-5010000000",
          reason: "Deduct CNY 5.01 down to CNY 4.99",
          idempotency_key: "v8-1-deduct-to-499",
        },
      ),
      200,
    );

    const t1 = t0 + 10_000;
    const fired = await runAlertsAndMailJob(f.db, {
      nowMs: t1,
      allowPrivateWebhooks: true,
      webhookSigningSecret: ALERT_SIGNING_SECRET,
      mailSender,
    });
    expect(fired.rulesTriggered).toBe(1);
    expect(fired.webhooksDelivered).toBe(1);
    expect(fired.mailJobsSent).toBe(1);
    expect(f.receivedWebhooks.length).toBe(1);
    expect(sentMails.length).toBe(1);
    expect(sentMails[0]!.to).toBe("alerts@example.com");

    const delivered = f.receivedWebhooks[0]!;
    expect(delivered.signature).toBe(signAlertPayload(delivered.rawBody, ALERT_SIGNING_SECRET));
    expect(delivered.parsed.current_value).toBe("4990000000");
    expect(delivered.parsed.threshold_atoms).toBe("5000000000");
    expect(delivered.parsed.currency).toBe("CNY");
    expect(delivered.parsed.rule_id).toBe(ruleId);

    for (let i = 1; i <= 10; i++) {
      await expectJson(
        await sendHttp(
          f.adminOrigin,
          "POST",
          `/admin/v1/orgs/${f.orgId}/wallet/adjust`,
          f.adminCookie,
          {
            cash_delta_atoms: "-10000000",
            reason: `Cooldown deduction ${i}`,
            idempotency_key: `v8-1-cooldown-deduct-${i}`,
          },
        ),
        200,
      );
      const res = await runAlertsAndMailJob(f.db, {
        nowMs: t1 + i * 60_000,
        allowPrivateWebhooks: true,
        webhookSigningSecret: ALERT_SIGNING_SECRET,
        mailSender,
      });
      expect(res.rulesTriggered).toBe(0);
    }
    expect(f.receivedWebhooks.length).toBe(1);
    expect(sentMails.length).toBe(1);

    const testPing = await expectJson<{ ok: boolean; http_status: number }>(
      await sendHttp(
        f.devClientOrigin,
        "POST",
        `/api/v1/orgs/${f.orgId}/alerts/${ruleId}/test`,
        f.ownerCookie,
      ),
      200,
    );
    expect(testPing.ok).toBe(true);
    expect(testPing.http_status).toBe(200);

    const deliveries = await expectJson<{ items: { channel: string; status: string }[] }>(
      await sendHttp(
        f.strictClientOrigin,
        "GET",
        `/api/v1/orgs/${f.orgId}/alerts/deliveries?rule_id=${ruleId}`,
        f.ownerCookie,
      ),
      200,
    );
    expect(deliveries.items.length).toBeGreaterThanOrEqual(3);
    expect(deliveries.items.every((d) => d.status === "DELIVERED")).toBe(true);

    await expectJson(
      await sendHttp(
        f.strictClientOrigin,
        "DELETE",
        `/api/v1/orgs/${f.orgId}/alerts/${ruleId}`,
        f.ownerCookie,
      ),
      200,
    );
  });

  test("V8-2: SSRF blocks 3/3 private/metadata webhook URLs with HTTP 400 ssrf_blocked, and 500 responses retry with exponential backoff until FAILED", async () => {
    const blockedUrls = [
      "http://127.0.0.1:1/hook",
      "http://10.0.0.1/hook",
      "http://169.254.169.254/latest",
    ];
    for (const url of blockedUrls) {
      const res = await sendHttp(
        f.strictClientOrigin,
        "POST",
        `/api/v1/orgs/${f.orgId}/alerts`,
        f.ownerCookie,
        {
          kind: "LOW_BALANCE",
          threshold_atoms: "5000000000",
          webhook_url: url,
          cooldown_seconds: 3600,
          enabled: true,
        },
      );
      expect(res.status).toBe(400);
      const body = (await res.json()) as { error: { code: string } };
      expect(body.error.code).toBe("ssrf_blocked");
    }

    const retryRule = await expectJson<{ alert_rule: { id: string } }>(
      await sendHttp(f.devClientOrigin, "POST", `/api/v1/orgs/${f.orgId}/alerts`, f.ownerCookie, {
        kind: "LOW_BALANCE",
        threshold_atoms: "9000000000",
        webhook_url: f.webhookUrl,
        cooldown_seconds: 3600,
        enabled: true,
      }),
      201,
    );
    const retryRuleId = retryRule.alert_rule.id;

    f.setWebhookStatus(500);
    const tBase = Date.UTC(2026, 11, 22, 12, 0, 0);

    const step1 = await runAlertsAndMailJob(f.db, {
      nowMs: tBase,
      allowPrivateWebhooks: true,
      webhookSigningSecret: ALERT_SIGNING_SECRET,
    });
    expect(step1.rulesTriggered).toBe(1);
    expect(step1.webhooksRetried).toBe(1);
    expect(step1.webhooksFailed).toBe(0);

    const [d1] = await f.db<{ status: string; attempts: number; last_http_status: number }[]>`
      SELECT status, attempts, last_http_status
      FROM public.alert_deliveries
      WHERE rule_id = ${retryRuleId}::uuid
    `;
    expect(d1!.status).toBe("PENDING");
    expect(d1!.attempts).toBe(1);
    expect(d1!.last_http_status).toBe(500);

    const premature = await runAlertsAndMailJob(f.db, {
      nowMs: tBase + 15_000,
      allowPrivateWebhooks: true,
      webhookSigningSecret: ALERT_SIGNING_SECRET,
    });
    expect(premature.webhooksRetried).toBe(0);

    const backoffOffsetsSec = [30, 90, 210, 450];
    for (let i = 0; i < backoffOffsetsSec.length; i++) {
      const step = await runAlertsAndMailJob(f.db, {
        nowMs: tBase + backoffOffsetsSec[i]! * 1_000,
        allowPrivateWebhooks: true,
        webhookSigningSecret: ALERT_SIGNING_SECRET,
      });
      if (i < backoffOffsetsSec.length - 1) {
        expect(step.webhooksRetried).toBe(1);
        expect(step.webhooksFailed).toBe(0);
      } else {
        expect(step.webhooksRetried).toBe(0);
        expect(step.webhooksFailed).toBe(1);
      }
    }

    const [dFinal] = await f.db<{ status: string; attempts: number; last_error: string }[]>`
      SELECT status, attempts, last_error
      FROM public.alert_deliveries
      WHERE rule_id = ${retryRuleId}::uuid
    `;
    expect(dFinal!.status).toBe("FAILED");
    expect(dFinal!.attempts).toBe(5);
    expect(dFinal!.last_error).toBe("http_500");

    f.setWebhookStatus(200);
    await expectJson(
      await sendHttp(
        f.strictClientOrigin,
        "DELETE",
        `/api/v1/orgs/${f.orgId}/alerts/${retryRuleId}`,
        f.ownerCookie,
      ),
      200,
    );
  });

  test("V8-3: 50 injected 500/402 errors trigger OPEN ERROR_BURST finding, RESOLVED suppresses duplicate replay, and PATCH /admin/v1/settings saves SMTP & monitor thresholds", async () => {
    const winStartMs = Math.floor(Date.now() / 60_000) * 60_000 - 120_000;
    for (let i = 0; i < 50; i++) {
      const status = i % 2 === 0 ? 500 : 402;
      const startedAtIso = new Date(winStartMs + (i % 50) * 1_000).toISOString();
      await f.db`
        INSERT INTO public.inference_request_logs (
          request_id, started_at, organization_id, api_key_id,
          operation, model_public_id, http_status, duration_ms, error_code
        )
        VALUES (
          ${fastUuidV7()}::uuid,
          ${startedAtIso}::timestamptz,
          ${f.orgId}::uuid,
          ${f.orgApiKeyId}::uuid,
          'chat',
          'pref-dual',
          ${status},
          12,
          ${status === 500 ? "upstream_error" : "insufficient_balance"}
        )
      `;
    }

    const replay1 = await expectJson<{
      summary: {
        findings_created: number;
        error_burst_findings: number;
        high_reject_rate_findings: number;
      };
    }>(
      await sendHttp(f.adminOrigin, "POST", "/admin/v1/usage-monitor/replay", f.adminCookie, {
        now_ms: winStartMs + 5_000,
      }),
      200,
    );
    expect(replay1.summary.error_burst_findings).toBe(1);
    expect(replay1.summary.findings_created).toBeGreaterThanOrEqual(1);

    const openList = await expectJson<{
      items: { id: string; rule_code: string; status: string; severity: string }[];
    }>(
      await sendHttp(
        f.adminOrigin,
        "GET",
        `/admin/v1/usage-monitor/findings?status=OPEN&rule_code=ERROR_BURST&organization_id=${f.orgId}`,
        f.adminCookie,
      ),
      200,
    );
    expect(openList.items.length).toBe(1);
    const findingId = openList.items[0]!.id;
    expect(openList.items[0]!.status).toBe("OPEN");
    expect(openList.items[0]!.severity).toBe("CRITICAL");

    const resolved = await expectJson<{
      finding: { id: string; status: string; resolved_at: string | null };
    }>(
      await sendHttp(
        f.adminOrigin,
        "PATCH",
        `/admin/v1/usage-monitor/findings/${findingId}`,
        f.adminCookie,
        { status: "RESOLVED" },
      ),
      200,
    );
    expect(resolved.finding.status).toBe("RESOLVED");
    expect(resolved.finding.resolved_at).not.toBeNull();

    const replay2 = await expectJson<{
      summary: { findings_created: number; error_burst_findings: number };
    }>(
      await sendHttp(f.adminOrigin, "POST", "/admin/v1/usage-monitor/replay", f.adminCookie, {
        now_ms: winStartMs + 5_000,
      }),
      200,
    );
    expect(replay2.summary.error_burst_findings).toBe(0);
    expect(replay2.summary.findings_created).toBe(0);

    const allBurst = await expectJson<{ items: { id: string; status: string }[] }>(
      await sendHttp(
        f.adminOrigin,
        "GET",
        `/admin/v1/usage-monitor/findings?rule_code=ERROR_BURST&organization_id=${f.orgId}`,
        f.adminCookie,
      ),
      200,
    );
    expect(allBurst.items.length).toBe(1);
    expect(allBurst.items[0]!.status).toBe("RESOLVED");

    await expectJson(
      await sendHttp(f.adminOrigin, "PATCH", "/admin/v1/settings", f.adminCookie, {
        smtp_enabled: true,
        smtp_host: "smtp.example.com",
        smtp_port: 587,
        smtp_user: "mailer",
        smtp_pass: "super-secret-smtp-pass",
        smtp_from: "alerts@example.com",
        usage_monitor_error_burst_threshold: 25,
        usage_monitor_spend_spike_multiplier: 6,
        default_min_balance_atoms: "1000000",
        reservation_output_cap_tokens: 8192,
      }),
      200,
    );

    const settingsRes = await expectJson<{
      settings: Record<string, unknown>;
    }>(await sendHttp(f.adminOrigin, "GET", "/admin/v1/settings", f.adminCookie), 200);
    expect(settingsRes.settings.smtp_host).toBe("smtp.example.com");
    expect(settingsRes.settings.smtp_port).toBe(587);
    expect(settingsRes.settings.smtp_pass).toBeUndefined();
    expect(settingsRes.settings.smtp_pass_configured).toBe(true);
    expect(settingsRes.settings.usage_monitor_error_burst_threshold).toBe(25);
    expect(settingsRes.settings.reservation_output_cap_tokens).toBe(8192);
  });

  test("V8-4: password change invalidates old password (10/10 401 vs 10/10 200) and session revocation returns 10/10 401 in < 100ms while current session stays 200", async () => {
    const loginS1 = await sendHttp(f.strictClientOrigin, "POST", "/api/v1/auth/login", undefined, {
      email: f.ownerEmail,
      password: f.ownerPassword,
    });
    expect(loginS1.status).toBe(200);
    const cookieS1 = extractCookie(loginS1, "stg_client_session");

    const loginS2 = await sendHttp(f.strictClientOrigin, "POST", "/api/v1/auth/login", undefined, {
      email: f.ownerEmail,
      password: f.ownerPassword,
    });
    expect(loginS2.status).toBe(200);
    const cookieS2 = extractCookie(loginS2, "stg_client_session");

    const sessionsS2 = await expectJson<{
      items: { id: string; current: boolean; audience: string }[];
    }>(await sendHttp(f.strictClientOrigin, "GET", "/api/v1/auth/sessions", cookieS2), 200);
    const s2Id = sessionsS2.items.find((s) => s.current)!.id;

    const sessionsS1 = await expectJson<{
      items: { id: string; current: boolean; audience: string }[];
    }>(await sendHttp(f.strictClientOrigin, "GET", "/api/v1/auth/sessions", cookieS1), 200);
    expect(sessionsS1.items.length).toBeGreaterThanOrEqual(2);
    expect(sessionsS1.items.find((s) => s.id === s2Id)?.current).toBe(false);

    const newPassword = "RotatedStrongPassword456!";
    const patchedMe = await expectJson<{ user: { name: string } }>(
      await sendHttp(f.strictClientOrigin, "PATCH", "/api/v1/auth/me", cookieS1, {
        name: "V8 Owner Updated",
        current_password: f.ownerPassword,
        new_password: newPassword,
      }),
      200,
    );
    expect(patchedMe.user.name).toBe("V8 Owner Updated");

    for (let i = 0; i < 10; i++) {
      const oldLogin = await sendHttp(
        f.strictClientOrigin,
        "POST",
        "/api/v1/auth/login",
        undefined,
        { email: f.ownerEmail, password: f.ownerPassword },
      );
      expect(oldLogin.status).toBe(401);
      await oldLogin.arrayBuffer();

      const newLogin = await sendHttp(
        f.strictClientOrigin,
        "POST",
        "/api/v1/auth/login",
        undefined,
        { email: f.ownerEmail, password: newPassword },
      );
      expect(newLogin.status).toBe(200);
      await newLogin.arrayBuffer();
    }

    const tKick = performance.now();
    await expectJson<{ revoked: boolean }>(
      await sendHttp(f.strictClientOrigin, "DELETE", `/api/v1/auth/sessions/${s2Id}`, cookieS1),
      200,
    );
    const firstCheckS2 = await sendHttp(f.strictClientOrigin, "GET", "/api/v1/auth/me", cookieS2);
    const kickLatencyMs = performance.now() - tKick;
    expect(firstCheckS2.status).toBe(401);
    await firstCheckS2.arrayBuffer();
    expect(kickLatencyMs).toBeLessThan(100);

    for (let i = 0; i < 9; i++) {
      const checkS2 = await sendHttp(f.strictClientOrigin, "GET", "/api/v1/auth/me", cookieS2);
      expect(checkS2.status).toBe(401);
      await checkS2.arrayBuffer();
    }

    const checkS1 = await expectJson<{ user: { name: string } }>(
      await sendHttp(f.strictClientOrigin, "GET", "/api/v1/auth/me", cookieS1),
      200,
    );
    expect(checkS1.user.name).toBe("V8 Owner Updated");

    const adminSessions = await expectJson<{ items: { id: string; current: boolean }[] }>(
      await sendHttp(f.adminOrigin, "GET", "/admin/v1/auth/sessions", f.adminCookie),
      200,
    );
    expect(adminSessions.items.some((s) => s.current)).toBe(true);
    const adminMe = await expectJson<{ user: { name: string } }>(
      await sendHttp(f.adminOrigin, "PATCH", "/admin/v1/auth/me", f.adminCookie, {
        name: "Ops Admin Renamed",
      }),
      200,
    );
    expect(adminMe.user.name).toBe("Ops Admin Renamed");
  });

  test("symptom: single-pass usageMonitor deduplicates overlapping request_ids, merges NULL api_key_id cohorts, and fires all 3 rules with exact metrics", async () => {
    const nowUtc = new Date();
    const monthStartMs = Date.UTC(nowUtc.getUTCFullYear(), nowUtc.getUTCMonth(), 1, 0, 5, 0);
    const winStartMs = Math.max(monthStartMs, Math.floor(Date.now() / 60_000) * 60_000 - 300_000);
    const winStartIso = new Date(winStartMs).toISOString();
    const todayDay = winStartIso.slice(0, 10);
    const yesterdayDay = new Date(winStartMs - 86_400_000).toISOString().slice(0, 10);
    const [modelRow] = await f.db<{ id: string }[]>`SELECT id FROM public.models LIMIT 1`;
    const modelId = modelRow!.id;

    await f.db`
      DELETE FROM public.usage_daily_rollups
      WHERE organization_id = ${f.orgId}::uuid
        AND day IN (${yesterdayDay}::date, ${todayDay}::date)
    `;

    const mkLog = (
      requestId: string,
      sec: number,
      apiKeyId: string | null,
      httpStatus: number,
      errorCode: string,
    ) => ({
      request_id: requestId,
      started_at: new Date(winStartMs + sec * 1_000).toISOString(),
      organization_id: f.orgId,
      api_key_id: apiKeyId,
      operation: "chat",
      model_public_id: "pref-dual",
      http_status: httpStatus,
      duration_ms: 10,
      error_code: errorCode,
    });
    const mkCharge = (
      requestId: string,
      sec: number,
      apiKeyId: string | null,
      status: "SETTLED" | "ERROR",
      cost: number,
      errorCode: string | null,
    ) => ({
      id: fastUuidV7(),
      request_id: requestId,
      created_at: new Date(winStartMs + sec * 1_000).toISOString(),
      organization_id: f.orgId,
      api_key_id: apiKeyId,
      model_id: modelId,
      operation: "chat",
      status,
      customer_currency: "USD",
      customer_cost_atoms: cost,
      cash_deducted_atoms: cost,
      error_code: errorCode,
    });

    const logRows: Record<string, unknown>[] = [];
    const chargeRows: Record<string, unknown>[] = [];
    for (let i = 0; i < 10; i++) {
      const reqId = fastUuidV7();
      logRows.push(mkLog(reqId, i + 1, f.orgApiKeyId, 500, "upstream_error"));
      chargeRows.push(mkCharge(reqId, i + 1, f.orgApiKeyId, "ERROR", 1_000_000, "upstream_error"));
      chargeRows.push(mkCharge(fastUuidV7(), i + 15, f.orgApiKeyId, "SETTLED", 500_000, null));
    }
    for (let i = 0; i < 5; i++) {
      logRows.push(mkLog(fastUuidV7(), i + 30, f.orgApiKeyId, 400, "bad_request"));
    }
    for (let i = 0; i < 6; i++) {
      logRows.push(mkLog(fastUuidV7(), i + 40, null, 402, "insufficient_balance"));
      chargeRows.push(mkCharge(fastUuidV7(), i + 40, null, "ERROR", 2_000_000, "upstream_timeout"));
    }
    await f.db`INSERT INTO public.inference_request_logs ${f.db(logRows)}`;
    await f.db`INSERT INTO public.usage_charges ${f.db(chargeRows)}`;
    await f.db`
      INSERT INTO public.usage_daily_rollups (
        day, organization_id, api_key_id, model_id, channel_id,
        customer_currency, request_count, customer_cost_atoms
      )
      VALUES
        (${todayDay}::date, ${f.orgId}::uuid, ${f.orgApiKeyId}::uuid, ${modelId}::uuid, ${NIL_UUID}::uuid, 'USD', 20, 159000000),
        (${todayDay}::date, ${f.orgId}::uuid, ${NIL_UUID}::uuid, ${modelId}::uuid, ${NIL_UUID}::uuid, 'USD', 6, 156000000)
    `;

    const summary = await runUsageMonitorEvaluation(f.db, {
      nowMs: winStartMs + 5_000,
      errorBurstThreshold: 10,
      highRejectRateBps: 5_000,
      highRejectMinRequests: 10,
      spendSpikeMultiplier: 5,
      spendSpikeMinAtoms: 1_000_000n,
    });
    expect(summary).toMatchObject({
      errorBurstFindings: 2,
      highRejectRateFindings: 2,
      spendSpikeFindings: 2,
      findingsCreated: 6,
    });

    const findings = await f.db<
      { api_key_id: string | null; rule_code: string; metrics: Record<string, unknown> }[]
    >`
      SELECT api_key_id, rule_code, metrics
      FROM public.usage_monitor_findings
      WHERE organization_id = ${f.orgId}::uuid
        AND window_start = ${winStartIso}::timestamptz
    `;
    const m = (keyId: string | null, rule: string) =>
      findings.find((r) => r.api_key_id === keyId && r.rule_code === rule)?.metrics;

    expect(m(f.orgApiKeyId, "ERROR_BURST")).toEqual({
      error_count: 10,
      total_count: 25,
      threshold: 10,
    });
    expect(m(f.orgApiKeyId, "HIGH_REJECT_RATE")).toEqual({
      reject_count: 15,
      total_count: 25,
      reject_rate_bps: 6000,
      threshold_bps: 5000,
    });
    expect(m(f.orgApiKeyId, "SPEND_SPIKE")).toMatchObject({
      minute_spend_atoms: "15000000",
      baseline_24h_atoms: "144000000",
    });
    expect(m(null, "ERROR_BURST")).toEqual({ error_count: 12, total_count: 12, threshold: 10 });
    expect(m(null, "HIGH_REJECT_RATE")).toEqual({
      reject_count: 12,
      total_count: 12,
      reject_rate_bps: 10000,
      threshold_bps: 5000,
    });
    expect(m(null, "SPEND_SPIKE")).toMatchObject({
      minute_spend_atoms: "12000000",
      baseline_24h_atoms: "144000000",
    });
  });
});
