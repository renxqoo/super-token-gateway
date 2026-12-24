import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createRedisQuotaGuard } from "@gateway/billing";
import { createDbPool, fastUuidV7, migrateDatabase } from "@gateway/db";
import { verifier } from "@gateway/runtime";
import {
  createConsoleApps,
  loadConsoleConfig,
  type ConsoleAppsInstance,
} from "../../apps/console-api/src/index.ts";
import { createGatewayApp, loadGatewayConfig } from "../../apps/gateway/src/index.ts";
import { expectJson, extractCookie } from "./v6-console-test-harness.ts";
import { sendHttp } from "./v6-customer-domain-fixture.ts";
import { findFreePort, startIsolatedPgRedis, waitFor } from "./v6-test-infra.ts";

const ENC_KEYS = "v1:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const KEY_PEPPER = "v6-admin-audit-regressions-pepper";
const ROOT_EMAIL = "audit-root@example.com";
const ROOT_PASS = "AuditRootPassword123!";
const BOOT_TOKEN = "v6-bootstrap-secret-token-99";
const ISO_TS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

type Method = "GET" | "POST" | "PATCH" | "DELETE";
type ErrBody = { error: { code: string } };
type IdRow = { id: string };
type KeyState = { enabled: boolean; revoked_at: string | null };
type CursorPage<T> = {
  items: T[];
  next_cursor: { before_created_at: string; before_id: string } | null;
  total: number;
};

let f!: Awaited<ReturnType<typeof createFixture>>;

const local = (port: number) => `http://127.0.0.1:${port}`;
const serve = (
  port: number,
  fetch: (r: Request, env?: { peerIp?: string | undefined }) => Response | Promise<Response>,
) =>
  Bun.serve({
    hostname: "127.0.0.1",
    port,
    fetch: (req, srv) => fetch(req, { peerIp: srv.requestIP(req)?.address }),
  });

const req = (
  url: string,
  method: Method,
  body?: unknown,
  cookie?: string | null,
  headers?: Record<string, string>,
) => {
  const u = new URL(url);
  return sendHttp(u.origin, method, `${u.pathname}${u.search}`, cookie, body, headers);
};

async function expectErr(res: Response, status: number, code: string) {
  expect(res.status).toBe(status);
  expect(((await res.json()) as ErrBody).error.code).toBe(code);
  return res;
}

const aReq = (
  m: Method,
  p: string,
  b?: unknown,
  c: string | null = f.adminCookie,
  h?: Record<string, string>,
) => req(`${f.adminOrigin}${p}`, m, b, c, h);
const aJson = <T>(m: Method, p: string, s: number, b?: unknown, c: string | null = f.adminCookie) =>
  aReq(m, p, b, c).then((r) => expectJson<T>(r, s));
const aErr = (
  m: Method,
  p: string,
  s: number,
  code: string,
  b?: unknown,
  c: string | null = f.adminCookie,
) => aReq(m, p, b, c).then((r) => expectErr(r, s, code));
const aGet = <T>(p: string) => aJson<T>("GET", p, 200);
const aDel = <T = unknown>(p: string) => aJson<T>("DELETE", p, 200);
const patchSettings = (b: Record<string, unknown>) => aJson("PATCH", "/admin/v1/settings", 200, b);
const patchUser = (id: string, b: Record<string, unknown>, c: string | null = f.adminCookie) =>
  aJson("PATCH", `/admin/v1/users/${id}`, 200, b, c);
const reloadSnap = () => f.gateway.deps.snapshotStore.reload();
const getSnap = () => f.gateway.deps.snapshotStore.get();
const loginReq = (email: string, password: string, ip: string) =>
  aReq("POST", "/admin/v1/auth/login", { email, password }, null, { "x-forwarded-for": ip });

async function adminLogin(email: string, password: string, ip: string) {
  const res = await loginReq(email, password, ip);
  expect(res.status).toBe(200);
  const cookie = extractCookie(res, "stg_admin_session");
  await res.arrayBuffer();
  return cookie;
}

const consoleCfg = (
  dbUrl: string,
  redisUrl: string,
  prefix: string,
  origins: readonly [string, string, string],
  token?: string,
) =>
  loadConsoleConfig({
    DATABASE_URL: dbUrl,
    REDIS_URL: redisUrl,
    REDIS_KEY_PREFIX: prefix,
    ENCRYPTION_KEYS: ENC_KEYS,
    KEY_PEPPER,
    INSECURE_LOCAL_DEV: "1",
    ALLOW_PRIVATE_UPSTREAM: "1",
    CLIENT_ORIGIN: origins[0],
    ADMIN_ORIGIN: origins[1],
    GATEWAY_BASE_URL: origins[2],
    TRUSTED_PROXY_CIDRS: "127.0.0.1/32,::1/128",
    ...(token ? { ADMIN_BOOTSTRAP_TOKEN: token } : {}),
  });

const bootPayload = (
  baseUrl: string,
  channel: string,
  models: string[],
  extra?: { email?: string; pass?: string; currency?: string },
) => ({
  ...(extra?.email ? { admin_email: extra.email } : {}),
  ...(extra?.pass ? { admin_password: extra.pass, admin_name: "Audit Admin" } : {}),
  ...(extra?.currency ? { default_settlement_currency: extra.currency } : {}),
  channel_name: channel,
  provider_preset: "openai",
  base_url: baseUrl,
  api_key: `sk-${channel}`,
  models: models.map((id) => ({
    public_id: id,
    upstream_model_id: id,
    supplier_rates_usd: { input: "1", output: "2" },
    customer_rates_usd: { input: "2", output: "4" },
  })),
  create_demo_api_key: false,
});

async function expectChat(
  rawKey: string,
  model: string,
  status: number,
  extra?: Record<string, unknown>,
  code?: string,
) {
  const res = await fetch(`${f.gatewayOrigin}/v1/chat/completions`, {
    method: "POST",
    headers: { authorization: `Bearer ${rawKey}`, "content-type": "application/json" },
    body: JSON.stringify({ model, messages: [{ role: "user", content: "hi" }], ...extra }),
  });
  if (code) await expectErr(res, status, code);
  else {
    expect(res.status).toBe(status);
    await res.arrayBuffer();
  }
}

async function registerClient(email: string, cur: "USD" | "CNY" | "POINTS", pass = "Password123!") {
  const res = await req(`${f.clientOrigin}/api/v1/auth/register`, "POST", {
    email,
    password: pass,
    name: email.split("@")[0]!,
    settlement_currency: cur,
  });
  const cookie = extractCookie(res, "stg_client_session");
  const d = await expectJson<{ user: IdRow; organization: IdRow }>(res, 201);
  return { userId: d.user.id, orgId: d.organization.id, cookie };
}

const adjustWallet = (orgId: string, delta: string, key: string) =>
  aJson("POST", `/admin/v1/orgs/${orgId}/wallet/adjust`, 200, {
    cash_delta_atoms: delta,
    reason: key,
    idempotency_key: key,
  });

const issueKey = async (orgId: string, cookie: string, name: string) => {
  const d = await expectJson<{ api_key: IdRow; secret_key: string }>(
    await req(`${f.clientOrigin}/api/v1/orgs/${orgId}/api-keys`, "POST", { name }, cookie),
    201,
  );
  return { id: d.api_key.id, secretKey: d.secret_key };
};

async function fundedKey(email: string, cur: "USD" | "CNY", atoms: string, tag: string) {
  const u = await registerClient(email, cur);
  await adjustWallet(u.orgId, atoms, tag);
  return { ...u, key: await issueKey(u.orgId, u.cookie, tag) };
}

const newAdmin = (email: string, password: string, name: string) =>
  aJson<{ user: IdRow }>("POST", "/admin/v1/platform-admins", 201, { email, password, name }).then(
    (r) => r.user.id,
  );

async function collectPages<T extends IdRow>(basePath: string, limit: number) {
  const items: T[] = [];
  let cursor: { before_created_at: string; before_id: string } | null = null;
  let total = -1;
  let pages = 0;
  while (pages < 50) {
    const qs = new URLSearchParams({ limit: String(limit), ...cursor });
    const sep = basePath.includes("?") ? "&" : "?";
    const page = await aGet<CursorPage<T>>(`${basePath}${sep}${qs.toString()}`);
    pages += 1;
    if (total === -1) total = page.total;
    expect(page.total).toBe(total);
    expect(page.items.length).toBeLessThanOrEqual(limit);
    items.push(...page.items);
    if (page.next_cursor === null) break;
    expect(page.items.length).toBe(limit);
    expect(page.next_cursor.before_id).toBe(page.items.at(-1)!.id);
    cursor = page.next_cursor;
  }
  return { items, total, pages };
}

async function runSuperAdminRace(
  cookieA: string,
  idA: string,
  cookieB: string,
  idB: string,
  patchBody: { role?: "USER"; disabled?: boolean },
) {
  let acquired!: () => void;
  let release!: () => void;
  const ready = new Promise<void>((r) => (acquired = r));
  const done = new Promise<void>((r) => (release = r));
  const holder = f.db.begin("isolation level read committed", async (tx) => {
    await tx`SELECT id FROM public.users WHERE role = 'SUPER_ADMIN' ORDER BY id ASC FOR UPDATE`;
    acquired();
    await done;
  });
  await ready;
  const race = Promise.all([
    aReq("PATCH", `/admin/v1/users/${idB}`, patchBody, cookieA),
    aReq("PATCH", `/admin/v1/users/${idA}`, patchBody, cookieB),
  ]);
  try {
    await waitFor(async () => {
      const [row] = await f.db<{ cnt: number }[]>`
        SELECT count(*)::int AS cnt FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%FROM public.users%'
      `;
      return (row?.cnt ?? 0) >= 2 ? true : null;
    }, 3_000);
  } finally {
    release();
    await holder.catch(() => undefined);
  }
  const [rA, rB] = await race;
  expect([rA.status, rB.status].sort((a, b) => a - b)).toEqual([200, 409]);
  const aWon = rA.status === 200;
  await expectErr(aWon ? rB : rA, 409, "last_super_admin");
  await (aWon ? rA : rB).arrayBuffer();
  const [active] = await f.db<{ cnt: number }[]>`
    SELECT count(*)::int AS cnt FROM public.users WHERE role = 'SUPER_ADMIN' AND disabled = false
  `;
  expect(active!.cnt).toBe(1);
  return {
    aWon,
    survivorCookie: aWon ? cookieA : cookieB,
    survivorId: aWon ? idA : idB,
    loserId: aWon ? idB : idA,
  };
}

async function createFixture() {
  const infra = await startIsolatedPgRedis({
    prefix: "/tmp/stg-v6-audit-reg-",
    pgUser: "stg_audit",
    dbName: "stg_audit",
  });
  const prefix = "stg_v6_audit";
  const quotaGuard = createRedisQuotaGuard(infra.redisUrl, {
    keyPrefix: prefix,
    defaultGwId: "gw-audit-1",
  });
  await waitFor(async () => ((await quotaGuard.ping()) ? true : null), 3_000);

  const upstreamBodies: Record<string, unknown>[] = [];
  const upstreamSrv = serve(0, async (r) => {
    const body = (await r.json().catch(() => ({}))) as Record<string, unknown>;
    upstreamBodies.push(body);
    return Response.json({
      id: `chatcmpl-audit-${upstreamBodies.length}`,
      object: "chat.completion",
      created: 1700000000,
      model: body.model ?? "model-alpha",
      choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
    });
  });
  const upstreamOrigin = local(upstreamSrv.port!);
  const gateway = createGatewayApp({
    db: infra.db,
    quotaGuard,
    config: loadGatewayConfig({
      DATABASE_URL: infra.databaseUrl,
      REDIS_URL: infra.redisUrl,
      REDIS_KEY_PREFIX: prefix,
      ENCRYPTION_KEYS: ENC_KEYS,
      KEY_PEPPER,
      ALLOW_PRIVATE_UPSTREAM: "1",
      ADAPTIVE_LOW_FLUSH_MS: "1",
      ADAPTIVE_HIGH_FLUSH_MS: "2",
    }),
  });
  await gateway.start();
  const gatewaySrv = serve(0, gateway.app.fetch);
  const gatewayOrigin = local(gatewaySrv.port!);
  const [cPort, aPort] = await Promise.all([findFreePort(), findFreePort()]);
  const [clientOrigin, adminOrigin] = [local(cPort), local(aPort)];
  const consoleApps = createConsoleApps({
    db: infra.db,
    quotaGuard,
    config: consoleCfg(infra.databaseUrl, infra.redisUrl, prefix, [
      clientOrigin,
      adminOrigin,
      gatewayOrigin,
    ]),
  });
  await consoleApps.start();
  const servers = [
    serve(cPort, consoleApps.clientApp.fetch),
    serve(aPort, consoleApps.adminApp.fetch),
    gatewaySrv,
    upstreamSrv,
  ];

  const bootRes = await req(
    `${adminOrigin}/admin/v1/quickstart/bootstrap`,
    "POST",
    bootPayload(upstreamOrigin, "audit-upstream", ["model-alpha", "model-capped", "model-beta"], {
      email: ROOT_EMAIL,
      pass: ROOT_PASS,
    }),
  );
  const adminCookie = extractCookie(bootRes, "stg_admin_session");
  const boot = await expectJson<{ models: IdRow[]; organization_id: string; admin_user: IdRow }>(
    bootRes,
    201,
  );
  await expectJson(
    await req(
      `${adminOrigin}/admin/v1/models/${boot.models[1]!.id}`,
      "PATCH",
      { max_output_tokens: 4096 },
      adminCookie,
    ),
    200,
  );
  await gateway.deps.snapshotStore.reload();

  return {
    db: infra.db,
    databaseUrl: infra.databaseUrl,
    redisUrl: infra.redisUrl,
    quotaGuard,
    gateway,
    gatewayOrigin,
    upstreamOrigin,
    clientOrigin,
    adminOrigin,
    adminCookie,
    rootAdminId: boot.admin_user.id,
    rootOrgId: boot.organization_id,
    modelAId: boot.models[0]!.id,
    modelBId: boot.models[2]!.id,
    upstreamBodies,
    async stop() {
      await Promise.allSettled(servers.map((s) => s.stop(true)));
      await consoleApps.close().catch(() => undefined);
      await gateway.close().catch(() => undefined);
      await quotaGuard.close().catch(() => undefined);
      await infra.stop().catch(() => undefined);
    },
  };
}

beforeAll(async () => {
  f = await createFixture();
});
afterAll(async () => {
  await f?.stop();
});

describe("V6 Admin Audit Regressions (P1-1..P2-7)", () => {
  test("P1-1: global_min_balance_cny_atoms, default_min_balance_atoms, reservation_output_cap_tokens, and points_per_usd enforce real runtime effects", async () => {
    await patchSettings({
      global_min_balance_usd_atoms: "0",
      global_min_balance_cny_atoms: "5000000000",
    });
    await reloadSnap();
    expect(getSnap().settings.globalMinBalanceCnyAtoms).toBe(5_000_000_000n);
    const cny = await fundedKey("p1-cny@example.com", "CNY", "3000000000", "p1-cny-below");
    await expectChat(
      cny.key.secretKey,
      "model-alpha",
      402,
      { max_tokens: 64 },
      "insufficient_balance",
    );
    await adjustWallet(cny.orgId, "5000000000", "p1-cny-above");
    await expectChat(cny.key.secretKey, "model-alpha", 200, { max_tokens: 64 });

    await patchSettings({
      default_settlement_currency: "USD",
      global_min_balance_cny_atoms: "0",
      default_min_balance_atoms: "123456789",
    });
    const org = await aJson<{ organization: { id: string; min_balance_atoms: string } }>(
      "POST",
      "/admin/v1/orgs",
      201,
      { name: "Default Min Org", settlement_currency: "USD", owner_email: ROOT_EMAIL },
    );
    expect(org.organization.min_balance_atoms).toBe("123456789");
    const [orgRow] = await f.db<{ min_balance_atoms: string }[]>`
      SELECT min_balance_atoms::text FROM public.organizations WHERE id = ${org.organization.id}::uuid
    `;
    expect(orgRow!.min_balance_atoms).toBe("123456789");

    await patchSettings({ default_min_balance_atoms: "0", reservation_output_cap_tokens: 128 });
    await reloadSnap();
    expect(getSnap().modelsByPublicId.get("model-capped")?.maxOutputTokens).toBe(4096);
    expect(getSnap().settings.reservationOutputCapTokens).toBe(128);
    const cap = await fundedKey("p1-cap@example.com", "USD", "50000000000", "p1-cap-fund");
    f.upstreamBodies.length = 0;
    await expectChat(cap.key.secretKey, "model-capped", 200, { max_tokens: 4096 });
    expect(f.upstreamBodies[0]!.max_tokens).toBe(128);
    await expectChat(cap.key.secretKey, "model-capped", 200);
    expect(f.upstreamBodies[1]!.max_completion_tokens ?? f.upstreamBodies[1]!.max_tokens).toBe(128);

    await patchSettings({ reservation_output_cap_tokens: 16_384, points_per_usd: 2500 });
    const [fxRow] = await f.db<
      { rate_numerator: string; rate_denominator: string; cancelled_at: string | null }[]
    >`
      SELECT rate_numerator::text, rate_denominator::text, cancelled_at::text FROM public.fx_rate_versions
      WHERE base_currency = 'USD' AND quote_currency = 'POINTS' AND cancelled_at IS NULL
      ORDER BY effective_from DESC, created_at DESC LIMIT 1
    `;
    expect(fxRow).toEqual({ rate_numerator: "2500", rate_denominator: "1", cancelled_at: null });
    const view = await aGet<{
      settings: { points_per_usd: number };
      effective_fx: { usd_to_points: Record<string, string | null> };
    }>("/admin/v1/settings");
    expect(view.settings.points_per_usd).toBe(2500);
    expect(view.effective_fx.usd_to_points).toMatchObject({
      source: "fx_rate_versions",
      rate_numerator: "2500",
      rate_denominator: "1",
    });
    expect(view.effective_fx.usd_to_points.effective_from).not.toBeNull();
    await reloadSnap();
  });

  test("P1-2: authenticated quickstart bootstrap never silently resets default_settlement_currency", async () => {
    await patchSettings({ default_settlement_currency: "CNY" });
    await aJson(
      "POST",
      "/admin/v1/quickstart/bootstrap",
      201,
      bootPayload(f.upstreamOrigin, "p1-2-extra", ["p1-2-model"], { currency: "USD" }),
    );
    const res = await aGet<{ settings: { default_settlement_currency: string } }>(
      "/admin/v1/settings",
    );
    expect(res.settings.default_settlement_currency).toBe("CNY");
    const [row] = await f.db<{ value: string }[]>`
      SELECT value::text FROM public.platform_settings WHERE key = 'default_settlement_currency'
    `;
    expect(JSON.parse(row!.value)).toBe("CNY");
    await patchSettings({ default_settlement_currency: "USD" });
  });

  test("P1-3: API key reversible disable clears tombstone on re-enable whereas DELETE permanently revokes", async () => {
    const { key } = await fundedKey("p1-3-keys@example.com", "USD", "20000000000", "p1-3-fund");
    const keyHash = verifier(key.secretKey, KEY_PEPPER);
    const keyPath = `/admin/v1/api-keys/${key.id}`;
    const patchKey = (enabled: boolean) =>
      aJson<{ api_key: KeyState }>("PATCH", keyPath, 200, { enabled });
    const dbKey = async () =>
      (
        await f.db<
          KeyState[]
        >`SELECT enabled, revoked_at::text FROM public.api_keys WHERE id = ${key.id}::uuid`
      )[0]!;
    await expectChat(key.secretKey, "model-alpha", 200);
    expect((await patchKey(false)).api_key).toMatchObject({ enabled: false, revoked_at: null });
    expect(await dbKey()).toEqual({ enabled: false, revoked_at: null });
    expect(await f.quotaGuard.isKeyRevoked(keyHash)).toBe(true);
    await expectChat(key.secretKey, "model-alpha", 401);

    expect((await patchKey(true)).api_key).toMatchObject({ enabled: true, revoked_at: null });
    expect(await f.quotaGuard.isKeyRevoked(keyHash)).toBe(false);
    const epoch = await f.quotaGuard.getConfigEpoch();
    await waitFor(async () => (getSnap().configEpoch >= epoch ? true : null), 3_000);
    await expectChat(key.secretKey, "model-alpha", 200);

    const del = await aDel<{ revoked: boolean; api_key: KeyState }>(keyPath);
    expect(del.revoked).toBe(true);
    expect(del.api_key.enabled).toBe(false);
    expect(del.api_key.revoked_at).not.toBeNull();
    const dbRev = await dbKey();
    expect(dbRev.enabled).toBe(false);
    expect(dbRev.revoked_at).not.toBeNull();
    expect(await f.quotaGuard.isKeyRevoked(keyHash)).toBe(true);
    await expectChat(key.secretKey, "model-alpha", 401);
    await aErr("PATCH", keyPath, 409, "api_key_revoked", { enabled: true });
  });

  test("P1-4: currency minor_digits <= decimals validation and referenced currency minor_digits immutability", async () => {
    const cur = (code: string, decimals: number, minor_digits: number) => ({
      code,
      name: code,
      symbol: "¤",
      decimals,
      minor_digits,
      kind: "FIAT",
      settlement_enabled: false,
      fiat_payment_enabled: false,
    });
    await aErr("POST", "/admin/v1/currencies", 400, "validation_error", cur("JPYX", 0, 2));
    await aJson("POST", "/admin/v1/currencies", 201, cur("KRWX", 1, 0));
    await aErr("PATCH", "/admin/v1/currencies/KRWX", 400, "validation_error", { minor_digits: 2 });
    const { currency } = await aJson<{ currency: { minor_digits: number } }>(
      "PATCH",
      "/admin/v1/currencies/KRWX",
      200,
      { minor_digits: 1 },
    );
    expect(currency.minor_digits).toBe(1);
    await aDel("/admin/v1/currencies/KRWX");
    await aErr("PATCH", "/admin/v1/currencies/USD", 409, "currency_in_use", { minor_digits: 3 });
    await aErr("PATCH", "/admin/v1/currencies/CNY", 409, "currency_in_use", { minor_digits: 0 });
    const rows = await f.db<{ code: string; minor_digits: number }[]>`
      SELECT code, minor_digits FROM public.currencies WHERE code IN ('USD', 'CNY') ORDER BY code
    `;
    expect([...rows]).toEqual([
      { code: "CNY", minor_digits: 2 },
      { code: "USD", minor_digits: 2 },
    ]);
  });

  test("P2-2: api_keys.last_used_at transitions from null to ISO timestamp after real Gateway inference and flushApiKeyUsage", async () => {
    const { orgId, key } = await fundedKey("p2-2-usage@example.com", "USD", "20000000000", "p2-2");
    const readLastUsed = () =>
      aGet<{ items: { id: string; last_used_at: string | null }[] }>(
        `/admin/v1/api-keys?organization_id=${orgId}`,
      ).then((r) => r.items.find((k) => k.id === key.id)?.last_used_at);
    expect(await readLastUsed()).toBeNull();
    const lowerMs = Date.now() - 5_000;
    await expectChat(key.secretKey, "model-alpha", 200);
    await f.gateway.flushApiKeyUsage();
    const ts = await readLastUsed();
    expect(ts).not.toBeNull();
    expect(ts!).toMatch(ISO_TS_RE);
    expect(Date.parse(ts!)).toBeGreaterThanOrEqual(lowerMs);
    expect(Date.parse(ts!)).toBeLessThanOrEqual(Date.now() + 5_000);
  });

  test("P2-3: cursor pagination, total counts, and organization_currency across users, orgs, api-keys, and usage-monitor findings", async () => {
    const [usd, cny, pts] = await Promise.all([
      registerClient("p2-3-usd@example.com", "USD"),
      registerClient("p2-3-cny@example.com", "CNY"),
      registerClient("p2-3-pts@example.com", "POINTS"),
    ]);
    await Promise.all([
      issueKey(usd.orgId, usd.cookie, "P2-3 USD 1"),
      issueKey(usd.orgId, usd.cookie, "P2-3 USD 2"),
      issueKey(cny.orgId, cny.cookie, "P2-3 CNY 1"),
      issueKey(pts.orgId, pts.cookie, "P2-3 PTS 1"),
      issueKey(pts.orgId, pts.cookie, "P2-3 PTS 2"),
    ]);
    const baseMs = Date.UTC(2026, 11, 22, 12, 0, 0);
    for (let i = 0; i < 5; i++) {
      await f.db`
        INSERT INTO public.usage_monitor_findings (
          id, organization_id, rule_code, severity, status, window_start, window_end, metrics, created_at
        ) VALUES (
          ${fastUuidV7()}::uuid, ${usd.orgId}::uuid, 'ERROR_BURST', 'CRITICAL', 'OPEN',
          ${new Date(baseMs - (i + 1) * 60_000).toISOString()}::timestamptz,
          ${new Date(baseMs - i * 60_000).toISOString()}::timestamptz,
          ${f.db.json({ index: i })},
          ${new Date(baseMs + (i === 2 ? 1 : i) * 1_000).toISOString()}::timestamptz
        )
      `;
    }

    const [dbUsers, dbOrgs, dbKeys, dbFindings] = await Promise.all([
      f.db<IdRow[]>`SELECT id FROM public.users`,
      f.db<
        { id: string; settlement_currency: string }[]
      >`SELECT id, settlement_currency FROM public.organizations`,
      f.db<IdRow[]>`SELECT id FROM public.api_keys`,
      f.db<IdRow[]>`SELECT id FROM public.usage_monitor_findings`,
    ]);
    const assertScan = async <T extends IdRow>(path: string, expected: readonly IdRow[]) => {
      const scanned = await collectPages<T>(path, 2);
      expect(scanned.pages).toBeGreaterThanOrEqual(3);
      expect(scanned.total).toBe(expected.length);
      expect(scanned.items.length, path).toBe(expected.length);
      expect(new Set(scanned.items.map((x) => x.id))).toEqual(new Set(expected.map((x) => x.id)));
      return scanned.items;
    };
    await assertScan("/admin/v1/users", dbUsers);
    await assertScan("/admin/v1/orgs?include_internal=true", dbOrgs);
    await assertScan("/admin/v1/usage-monitor/findings", dbFindings);
    const keys = await assertScan<{
      id: string;
      organization_id: string;
      organization_currency: string | null;
    }>("/admin/v1/api-keys?include_internal=true", dbKeys);
    const curByOrg = new Map(dbOrgs.map((o) => [o.id, o.settlement_currency]));
    const seen = new Set<string>();
    for (const k of keys) {
      expect(k.organization_currency).toBe(curByOrg.get(k.organization_id)!);
      if (k.organization_currency) seen.add(k.organization_currency);
    }
    expect(seen.has("USD") && seen.has("CNY") && seen.has("POINTS")).toBe(true);
  });

  test("P2-5: admin auth rate limit, audit trail, user diff changes, last-SUPER_ADMIN concurrent guard, and ADMIN_BOOTSTRAP_TOKEN", async () => {
    const [secEmail, secPass, secNew, ip55] = [
      "sec-admin@example.com",
      "SecAdminPassword123!",
      "SecAdminRotatedPassword456!",
      "203.0.113.55",
    ];
    const secUserId = await newAdmin(secEmail, secPass, "Sec Admin");
    for (let i = 0; i < 5; i++)
      await expectErr(
        await loginReq(secEmail, "WrongPassword999!", ip55),
        401,
        "invalid_credentials",
      );
    const locked = await expectErr(
      await loginReq(secEmail, secPass, ip55),
      429,
      "rate_limit_exceeded",
    );
    expect(Number(locked.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);

    const secCookie = await adminLogin(secEmail, secPass, "203.0.113.56");
    await aJson(
      "PATCH",
      "/admin/v1/auth/me",
      200,
      { current_password: secPass, new_password: secNew },
      secCookie,
    );
    await aJson("POST", "/admin/v1/auth/logout", 200, undefined, secCookie);

    const authLogs = await f.db<{ action: string; reason: string | null }[]>`
      SELECT action, payload->>'reason' AS reason FROM public.admin_audit_logs
      WHERE action IN ('admin_auth.login_failed', 'admin_auth.login_success', 'admin_auth.logout', 'auth.password_change')
    `;
    const failed = authLogs.filter((r) => r.action === "admin_auth.login_failed");
    expect(failed.length).toBeGreaterThanOrEqual(6);
    expect(failed.some((r) => r.reason === "account_lockout")).toBe(true);
    for (const act of ["admin_auth.login_success", "admin_auth.logout", "auth.password_change"])
      expect(authLogs.some((r) => r.action === act)).toBe(true);

    const diffUserId = await newAdmin("audit-diff-user@example.com", "DiffAdminPassword123!", "D");
    await patchUser(diffUserId, { role: "USER", disabled: true });
    const diffAudit = await aGet<{
      items: { target_id: string; payload: { changes?: Record<string, unknown> } }[];
    }>("/admin/v1/audit-logs?action=user.update&limit=20");
    expect(diffAudit.items.find((x) => x.target_id === diffUserId)?.payload.changes).toEqual({
      role: { before: "SUPER_ADMIN", after: "USER" },
      disabled: { before: false, after: true },
    });

    const secActive = await adminLogin(secEmail, secNew, "203.0.113.57");
    const demote = await runSuperAdminRace(f.adminCookie, f.rootAdminId, secActive, secUserId, {
      role: "USER",
    });
    await patchUser(demote.loserId, { role: "SUPER_ADMIN" }, demote.survivorCookie);
    const disable = await runSuperAdminRace(f.adminCookie, f.rootAdminId, secActive, secUserId, {
      disabled: true,
    });
    await aErr(
      "PATCH",
      `/admin/v1/users/${disable.survivorId}`,
      409,
      "cannot_modify_self",
      { role: "USER" },
      disable.survivorCookie,
    );
    if (!disable.aWon) {
      await patchUser(f.rootAdminId, { role: "SUPER_ADMIN", disabled: false }, secActive);
      f.adminCookie = await adminLogin(ROOT_EMAIL, ROOT_PASS, "203.0.113.58");
    }
    await patchUser(secUserId, { role: "USER" });

    const pgUrl = (db: string) => new URL(`/${db}`, f.databaseUrl).toString();
    const pgAdmin = createDbPool(pgUrl("postgres"), "migration");
    await pgAdmin
      .unsafe("CREATE DATABASE stg_audit_boot")
      .finally(() => pgAdmin.close({ timeout: 2 }));
    const bootDb = createDbPool(pgUrl("stg_audit_boot"), "console");
    const [bCPort, bAPort] = await Promise.all([findFreePort(), findFreePort()]);
    const bOrig = local(bAPort);
    let bootConsole: ConsoleAppsInstance | null = null;
    let bootSrv: ReturnType<typeof Bun.serve> | null = null;
    try {
      await migrateDatabase(bootDb);
      bootConsole = createConsoleApps({
        db: bootDb,
        config: consoleCfg(
          pgUrl("stg_audit_boot"),
          f.redisUrl,
          "stg_v6_audit_boot",
          [local(bCPort), bOrig, f.gatewayOrigin],
          BOOT_TOKEN,
        ),
      });
      await bootConsole.start();
      bootSrv = serve(bAPort, bootConsole.adminApp.fetch);
      const getStatus = () =>
        req(`${bOrig}/admin/v1/quickstart/status`, "GET").then((r) =>
          expectJson<Record<string, boolean>>(r, 200),
        );
      expect(await getStatus()).toMatchObject({
        initialized: false,
        has_super_admin: false,
        requires_bootstrap_token: true,
      });
      const bBody = bootPayload(f.upstreamOrigin, "boot-upstream", ["boot-alpha"], {
        email: "boot-owner@example.com",
        pass: "BootOwnerPassword123!",
      });
      const bPost = (h?: Record<string, string>) =>
        req(`${bOrig}/admin/v1/quickstart/bootstrap`, "POST", bBody, null, h);
      await expectErr(await bPost(), 403, "invalid_bootstrap_token");
      await expectErr(
        await bPost({ "x-admin-bootstrap-token": "wrong-token" }),
        403,
        "invalid_bootstrap_token",
      );
      const ok = await expectJson<{ admin_user: { email: string; role: string } }>(
        await bPost({ "x-admin-bootstrap-token": BOOT_TOKEN }),
        201,
      );
      expect(ok.admin_user).toMatchObject({ email: "boot-owner@example.com", role: "SUPER_ADMIN" });
      expect(await getStatus()).toMatchObject({
        initialized: true,
        has_super_admin: true,
        requires_bootstrap_token: true,
      });
    } finally {
      await bootSrv?.stop(true);
      await bootConsole?.close().catch(() => undefined);
      await bootDb.close({ timeout: 2 }).catch(() => undefined);
    }
  });

  test("P2-7: cross-model rate cards are rejected for EXACT_RATE_CARD modifiers and EXACT_PRICE org overrides", async () => {
    const cardId = (
      await aGet<{ items: IdRow[] }>(
        `/admin/v1/pricing/versions?model_id=${f.modelBId}&side=CUSTOMER&currency=USD`,
      )
    ).items[0]!.id;
    const mod = (name: string, model: string) => ({
      name,
      layer: "COMMERCIAL",
      kind: "EXACT_RATE_CARD",
      stacking: "EXCLUSIVE",
      priority: 10,
      enabled: true,
      match: { side: "CUSTOMER", model },
      rate_card_price_version_id: cardId,
    });
    const mPath = "/admin/v1/pricing/modifiers";
    await aErr("POST", mPath, 400, "validation_error", mod("bad", "model-alpha"));
    const { modifier } = await aJson<{ modifier: IdRow }>(
      "POST",
      mPath,
      201,
      mod("ok", "model-beta"),
    );
    await aDel(`${mPath}/${modifier.id}`);
    const oPath = "/admin/v1/pricing/overrides";
    const ovr = (model_id: string) => ({
      organization_id: f.rootOrgId,
      model_id,
      operation: "*",
      override_kind: "EXACT_PRICE",
      price_version_id: cardId,
      enabled: true,
    });
    await aErr("POST", oPath, 400, "validation_error", ovr(f.modelAId));
    const { override } = await aJson<{ override: IdRow }>("POST", oPath, 201, ovr(f.modelBId));
    await aDel(`${oPath}/${override.id}`);
  });
});
