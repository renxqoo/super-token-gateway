import { publicInferencePaths } from "@gateway/contracts";
import { once } from "node:events";
import { createServer } from "node:net";

type DockerStatsEntry = {
  readonly Name?: string;
  readonly MemUsage?: string;
  readonly MemPerc?: string;
  readonly CPUPerc?: string;
};

type ServiceMemorySample = {
  readonly service: string;
  readonly container: string;
  readonly raw: string;
  readonly bytes: number;
  readonly mib: number;
};

const CORE_APP_SERVICES = ["gateway", "console-api", "worker", "caddy"] as const;
const FULL_STACK_SERVICES = [...CORE_APP_SERVICES, "postgres", "redis"] as const;

async function findFreePort(): Promise<number> {
  const srv = createServer();
  srv.listen(0, "127.0.0.1");
  await once(srv, "listening");
  const addr = srv.address();
  if (!addr || typeof addr !== "object") throw new Error("Failed to allocate host port");
  await new Promise<void>((done) => srv.close(() => done()));
  return addr.port;
}

async function runDocker(
  args: readonly string[],
  env: Record<string, string>,
  options?: { readonly inheritStdio?: boolean; readonly allowFailure?: boolean },
): Promise<{ readonly code: number; readonly stdout: string; readonly stderr: string }> {
  const inherit = options?.inheritStdio === true;
  const proc = Bun.spawn(["docker", ...args], {
    env,
    stdout: inherit ? "inherit" : "pipe",
    stderr: inherit ? "inherit" : "pipe",
  });
  const [code, stdout, stderr] = await Promise.all([
    proc.exited,
    inherit ? Promise.resolve("") : new Response(proc.stdout).text(),
    inherit ? Promise.resolve("") : new Response(proc.stderr).text(),
  ]);
  if (code !== 0 && !options?.allowFailure) {
    throw new Error(`docker ${args.join(" ")} failed (exit ${code}): ${stderr || stdout}`);
  }
  return { code, stdout, stderr };
}

function parseDockerBytes(token: string): number {
  const match = /^([0-9]+(?:\.[0-9]+)?)\s*([A-Za-z]+)$/.exec(token.trim());
  if (!match) {
    throw new Error(`Unable to parse docker memory token: ${token}`);
  }
  const value = Number(match[1]);
  const unit = match[2]!;
  const multipliers: Record<string, number> = {
    B: 1,
    kB: 1_000,
    KB: 1_000,
    MB: 1_000 ** 2,
    GB: 1_000 ** 3,
    TB: 1_000 ** 4,
    KiB: 1024,
    MiB: 1024 ** 2,
    GiB: 1024 ** 3,
    TiB: 1024 ** 4,
  };
  const scale = multipliers[unit];
  if (!scale || !Number.isFinite(value)) {
    throw new Error(`Unsupported docker memory unit: ${token}`);
  }
  return Math.round(value * scale);
}

function extractCookiePair(response: Response, name: string): string {
  for (const raw of response.headers.getSetCookie()) {
    const pair = raw.split(";", 1)[0]?.trim() ?? "";
    if (pair.startsWith(`${name}=`)) return pair;
  }
  throw new Error(`Missing Set-Cookie header for ${name}`);
}

async function fetchViaCaddy(
  baseUrl: string,
  host: string,
  path: string,
  init?: RequestInit,
): Promise<Response> {
  const headers = new Headers(init?.headers);
  headers.set("host", host);
  return fetch(`${baseUrl}${path}`, {
    ...init,
    headers,
    signal: init?.signal ?? AbortSignal.timeout(10_000),
  });
}

async function waitForSubdomainReady(
  baseUrl: string,
  host: string,
  deadlineMs: number,
): Promise<Record<string, unknown>> {
  let lastState = "unreachable";
  while (Date.now() < deadlineMs) {
    try {
      const res = await fetchViaCaddy(baseUrl, host, "/readyz", {
        signal: AbortSignal.timeout(2_000),
      });
      if (res.status === 200) {
        const body = (await res.json()) as Record<string, unknown>;
        if (body.status === "ready") return body;
        lastState = `status=${String(body.status)}`;
      } else {
        lastState = `HTTP ${res.status}`;
      }
    } catch (error) {
      lastState = error instanceof Error ? error.message : String(error);
    }
    await Bun.sleep(200);
  }
  throw new Error(`Timed out waiting for ${host}/readyz (${lastState})`);
}

function assertStatus(actual: number, expected: number, label: string): void {
  if (actual !== expected) {
    throw new Error(`A4 assertion failed [${label}]: expected HTTP ${expected}, got ${actual}`);
  }
}

async function collectMemoryStats(
  project: string,
  composeEnv: Record<string, string>,
): Promise<ServiceMemorySample[]> {
  const ps = await runDocker(
    [
      "ps",
      "--filter",
      `label=com.docker.compose.project=${project}`,
      "--format",
      '{{.Names}}\t{{.Label "com.docker.compose.service"}}',
    ],
    composeEnv,
  );
  const serviceByContainer = new Map<string, string>();
  for (const line of ps.stdout.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const [name, service] = trimmed.split("\t");
    if (name && service) serviceByContainer.set(name, service);
  }
  const containerNames = [...serviceByContainer.keys()].sort();
  if (containerNames.length === 0) {
    throw new Error(`No running containers found for project ${project}`);
  }
  const stats = await runDocker(
    ["stats", "--no-stream", "--format", "json", ...containerNames],
    composeEnv,
  );
  const samples: ServiceMemorySample[] = [];
  for (const line of stats.stdout.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const entry = JSON.parse(trimmed) as DockerStatsEntry;
    const container = entry.Name ?? "";
    const service = serviceByContainer.get(container) ?? container;
    const usedRaw = (entry.MemUsage ?? "").split("/")[0]?.trim() ?? "";
    const bytes = parseDockerBytes(usedRaw);
    samples.push({
      service,
      container,
      raw: usedRaw,
      bytes,
      mib: Number((bytes / (1024 * 1024)).toFixed(2)),
    });
  }
  return samples.sort((a, b) => a.service.localeCompare(b.service));
}

const skipBuild = Bun.argv.includes("--skip-build");
const keepStack = Bun.argv.includes("--keep");
const project = process.env.STG_QUICKSTART_PROJECT?.trim() || "stg-qs";
const domain = process.env.STG_DOMAIN?.trim() || "localhost";
const httpPort = process.env.STG_HTTP_PORT?.trim()
  ? Number(process.env.STG_HTTP_PORT)
  : await findFreePort();
const httpsPort = process.env.STG_HTTPS_PORT?.trim()
  ? Number(process.env.STG_HTTPS_PORT)
  : await findFreePort();

const apiHost = `api.${domain}`;
const appHost = `app.${domain}`;
const adminHost = `admin.${domain}`;
const caddyBaseUrl = `http://127.0.0.1:${httpPort}`;
const appOrigin = `http://${appHost}:${httpPort}`;
const adminOrigin = `http://${adminHost}:${httpPort}`;

const composeEnv: Record<string, string> = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  ),
  STG_DOMAIN: domain,
  STG_SCHEME: "http",
  STG_AUTO_HTTPS: "off",
  STG_HTTP_PORT: String(httpPort),
  STG_HTTPS_PORT: String(httpsPort),
  INSECURE_LOCAL_DEV: "1",
  ALLOW_PRIVATE_UPSTREAM: "true",
};

const composePrefix = ["compose", "-p", project, "--profile", "test"] as const;

await runDocker(["info", "--format", "{{.ServerVersion}}"], composeEnv);

if (!skipBuild) {
  await runDocker([...composePrefix, "build"], composeEnv, { inheritStdio: true });
}

await runDocker([...composePrefix, "down", "-v", "--remove-orphans"], composeEnv, {
  allowFailure: true,
});

try {
  const a1Start = performance.now();
  await runDocker([...composePrefix, "up", "-d"], composeEnv, { inheritStdio: true });
  const readyDeadline = Date.now() + 60_000;
  await Promise.all([
    waitForSubdomainReady(caddyBaseUrl, apiHost, readyDeadline),
    waitForSubdomainReady(caddyBaseUrl, appHost, readyDeadline),
    waitForSubdomainReady(caddyBaseUrl, adminHost, readyDeadline),
  ]);
  const a1ElapsedSec = Number(((performance.now() - a1Start) / 1000).toFixed(2));
  if (a1ElapsedSec > 60) {
    throw new Error(`A1 cold-start SLA exceeded: ${a1ElapsedSec}s > 60s`);
  }

  const a2Start = performance.now();
  const preStatusRes = await fetchViaCaddy(caddyBaseUrl, adminHost, "/admin/v1/quickstart/status");
  if (preStatusRes.status !== 200) {
    throw new Error(`A2 pre-status failed: HTTP ${preStatusRes.status}`);
  }
  const preStatus = (await preStatusRes.json()) as { initialized?: boolean };
  if (preStatus.initialized !== false) {
    throw new Error(`Expected fresh stack initialized=false, got ${JSON.stringify(preStatus)}`);
  }

  const bootstrapRes = await fetchViaCaddy(
    caddyBaseUrl,
    adminHost,
    "/admin/v1/quickstart/bootstrap",
    {
      method: "POST",
      headers: {
        origin: adminOrigin,
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        admin_email: "operator@quickstart.test",
        admin_password: "OperatorPassword123!",
        admin_name: "Quickstart Operator",
        channel_name: "mock-openai",
        provider_preset: "openai",
        base_url: "http://mock-providers:9088/openai",
        api_key: "sk-quickstart-mock-upstream-key",
        models: [
          {
            public_id: "gpt-4o-mini",
            upstream_model_id: "gpt-4o-mini",
            display_name: "GPT-4o Mini",
            supplier_rates_usd: { input: "0.15", output: "0.6" },
            customer_rates_usd: { input: "0.2", output: "0.8" },
          },
        ],
        create_demo_api_key: true,
        initial_grant_atoms: "5000000000",
      }),
    },
  );
  if (bootstrapRes.status !== 201) {
    throw new Error(
      `A2 quickstart bootstrap failed: HTTP ${bootstrapRes.status} ${await bootstrapRes.text()}`,
    );
  }
  const adminCookie = extractCookiePair(bootstrapRes, "stg_admin_session");
  const bootstrapJson = (await bootstrapRes.json()) as {
    demo_api_key: { secret_key: string } | null;
  };
  const demoApiKey = bootstrapJson.demo_api_key?.secret_key;
  if (!demoApiKey) {
    throw new Error("A2 quickstart bootstrap did not return demo_api_key");
  }

  let inferenceOk = false;
  let lastInferenceStatus = 0;
  const inferenceDeadline = Date.now() + 15_000;
  while (Date.now() < inferenceDeadline) {
    const res = await fetchViaCaddy(caddyBaseUrl, apiHost, publicInferencePaths.chat, {
      method: "POST",
      headers: {
        authorization: `Bearer ${demoApiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: "gpt-4o-mini",
        messages: [{ role: "user", content: "hello quickstart container" }],
        max_tokens: 32,
      }),
    });
    lastInferenceStatus = res.status;
    if (res.status === 200) {
      const payload = (await res.json()) as { choices?: { message?: { content?: string } }[] };
      if (payload.choices?.[0]?.message?.content) {
        inferenceOk = true;
        break;
      }
    }
    await Bun.sleep(150);
  }
  if (!inferenceOk) {
    throw new Error(`A2 first inference failed (last status=${lastInferenceStatus})`);
  }
  const a2ElapsedSec = Number(((performance.now() - a2Start) / 1000).toFixed(2));
  if (a2ElapsedSec > 180) {
    throw new Error(`A2 first-request SLA exceeded: ${a2ElapsedSec}s > 180s`);
  }

  await Bun.sleep(1_000);
  const memorySamples = await collectMemoryStats(project, composeEnv);
  const byService = new Map(memorySamples.map((sample) => [sample.service, sample]));
  for (const required of FULL_STACK_SERVICES) {
    if (!byService.has(required)) {
      throw new Error(`A3 missing container stats for required service: ${required}`);
    }
  }
  const appStackBytes = CORE_APP_SERVICES.reduce(
    (sum, name) => sum + (byService.get(name)?.bytes ?? 0),
    0,
  );
  const fullStackBytes = FULL_STACK_SERVICES.reduce(
    (sum, name) => sum + (byService.get(name)?.bytes ?? 0),
    0,
  );
  const appStackMiB = Number((appStackBytes / (1024 * 1024)).toFixed(2));
  const fullStackMiB = Number((fullStackBytes / (1024 * 1024)).toFixed(2));
  if (appStackMiB > 512) {
    throw new Error(`A3 app stack memory exceeded 512 MiB: ${appStackMiB} MiB`);
  }
  if (fullStackMiB > 1024) {
    throw new Error(`A3 full stack memory exceeded 1024 MiB: ${fullStackMiB} MiB`);
  }

  const regRes = await fetchViaCaddy(caddyBaseUrl, appHost, "/api/v1/auth/register", {
    method: "POST",
    headers: {
      origin: appOrigin,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      email: "developer@quickstart.test",
      password: "DeveloperPassword123!",
      name: "Quickstart Developer",
      settlement_currency: "USD",
    }),
  });
  if (regRes.status !== 201) {
    throw new Error(`A4 developer registration failed: HTTP ${regRes.status}`);
  }
  const clientCookie = extractCookiePair(regRes, "stg_client_session");
  const clientOrgId = ((await regRes.json()) as { organization: { id: string } }).organization.id;

  const [appHtmlRes, adminHtmlRes] = await Promise.all([
    fetchViaCaddy(caddyBaseUrl, appHost, "/"),
    fetchViaCaddy(caddyBaseUrl, adminHost, "/"),
  ]);
  assertStatus(appHtmlRes.status, 200, "app SPA /");
  assertStatus(adminHtmlRes.status, 200, "admin SPA /");
  if (!(appHtmlRes.headers.get("content-type") ?? "").includes("text/html")) {
    throw new Error("app SPA / did not return text/html");
  }
  if (!(adminHtmlRes.headers.get("content-type") ?? "").includes("text/html")) {
    throw new Error("admin SPA / did not return text/html");
  }

  assertStatus(
    (
      await fetchViaCaddy(caddyBaseUrl, appHost, "/api/v1/auth/me", {
        headers: { cookie: clientCookie },
      })
    ).status,
    200,
    "app valid client cookie",
  );
  assertStatus(
    (
      await fetchViaCaddy(caddyBaseUrl, adminHost, "/admin/v1/auth/me", {
        headers: { cookie: adminCookie },
      })
    ).status,
    200,
    "admin valid admin cookie",
  );

  let a4Checks = 0;
  for (const path of ["/api/v1/auth/me", "/admin/v1/auth/me", "/internal/v1/health", "/metrics"]) {
    const res = await fetchViaCaddy(caddyBaseUrl, apiHost, path);
    assertStatus(res.status, 404, `api ${path}`);
    a4Checks += 1;
  }

  for (const path of ["/admin/v1/auth/me", "/admin/v1/quickstart/status", "/metrics"]) {
    const res = await fetchViaCaddy(caddyBaseUrl, appHost, path);
    assertStatus(res.status, 404, `app ${path}`);
    a4Checks += 1;
  }

  for (const path of ["/api/v1/auth/me", "/api/v1/orgs", "/metrics"]) {
    const res = await fetchViaCaddy(caddyBaseUrl, adminHost, path);
    assertStatus(res.status, 404, `admin ${path}`);
    a4Checks += 1;
  }

  const adminToken = adminCookie.split("=")[1]!;
  const clientToken = clientCookie.split("=")[1]!;
  assertStatus(
    (
      await fetchViaCaddy(caddyBaseUrl, appHost, "/api/v1/auth/me", {
        headers: { cookie: adminCookie },
      })
    ).status,
    401,
    "app with admin cookie",
  );
  assertStatus(
    (
      await fetchViaCaddy(caddyBaseUrl, appHost, "/api/v1/auth/me", {
        headers: { cookie: `stg_client_session=${adminToken}` },
      })
    ).status,
    401,
    "app with forged client cookie from admin token",
  );
  assertStatus(
    (
      await fetchViaCaddy(caddyBaseUrl, adminHost, "/admin/v1/auth/me", {
        headers: { cookie: clientCookie },
      })
    ).status,
    401,
    "admin with client cookie",
  );
  assertStatus(
    (
      await fetchViaCaddy(caddyBaseUrl, adminHost, "/admin/v1/auth/me", {
        headers: { cookie: `stg_admin_session=${clientToken}` },
      })
    ).status,
    401,
    "admin with forged admin cookie from client token",
  );
  a4Checks += 4;

  const csrfTargets: readonly {
    readonly label: string;
    readonly host: string;
    readonly path: string;
    readonly cookie: string;
    readonly validOrigin: string;
    readonly otherOrigin: string;
  }[] = [
    {
      label: "app",
      host: appHost,
      path: `/api/v1/orgs/${clientOrgId}/api-keys`,
      cookie: clientCookie,
      validOrigin: appOrigin,
      otherOrigin: adminOrigin,
    },
    {
      label: "admin",
      host: adminHost,
      path: "/admin/v1/models",
      cookie: adminCookie,
      validOrigin: adminOrigin,
      otherOrigin: appOrigin,
    },
  ];

  for (const target of csrfTargets) {
    const variants: readonly { readonly name: string; readonly headers: Record<string, string> }[] =
      [
        {
          name: "missing-origin",
          headers: { cookie: target.cookie, "content-type": "application/json" },
        },
        {
          name: "evil-origin",
          headers: {
            cookie: target.cookie,
            origin: "https://evil.attacker.test",
            "content-type": "application/json",
          },
        },
        {
          name: "cross-subdomain-origin",
          headers: {
            cookie: target.cookie,
            origin: target.otherOrigin,
            "content-type": "application/json",
          },
        },
        {
          name: "cross-site-sec-fetch",
          headers: {
            cookie: target.cookie,
            origin: target.validOrigin,
            "sec-fetch-site": "cross-site",
            "content-type": "application/json",
          },
        },
      ];
    for (const variant of variants) {
      const res = await fetchViaCaddy(caddyBaseUrl, target.host, target.path, {
        method: "POST",
        headers: variant.headers,
        body: "{}",
      });
      assertStatus(res.status, 403, `csrf ${target.label} ${variant.name}`);
      a4Checks += 1;
    }
  }

  console.log(
    JSON.stringify(
      {
        pass: true,
        project,
        domain,
        http_port: httpPort,
        a1_cold_start: {
          elapsed_sec: a1ElapsedSec,
          limit_sec: 60,
          pass: a1ElapsedSec <= 60,
        },
        a2_quickstart_first_inference: {
          elapsed_sec: a2ElapsedSec,
          limit_sec: 180,
          pass: a2ElapsedSec <= 180,
        },
        a3_memory: {
          app_stack_mib: appStackMiB,
          app_stack_limit_mib: 512,
          full_stack_mib: fullStackMiB,
          full_stack_limit_mib: 1024,
          containers: memorySamples,
          pass: appStackMiB <= 512 && fullStackMiB <= 1024,
        },
        a4_subdomain_isolation_and_csrf: {
          checks_passed: a4Checks,
          reject_rate: "100%",
          spa_frontends_served: true,
          pass: true,
        },
      },
      null,
      2,
    ),
  );
} finally {
  if (!keepStack) {
    await runDocker([...composePrefix, "down", "-v", "--remove-orphans"], composeEnv, {
      allowFailure: true,
    });
  }
}
