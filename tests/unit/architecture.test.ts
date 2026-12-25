import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { posix } from "node:path";
import { publicInferencePaths } from "@gateway/contracts";
import { loadConsoleConfig } from "../../apps/console-api/src/config.ts";
import { loadGatewayConfig } from "../../apps/gateway/src/config.ts";
import { loadWorkerConfig } from "../../apps/worker/src/config.ts";
import { EMBEDDED_MIGRATION_SOURCES } from "../../packages/db/src/migrations/embedded.ts";
import { SERVER_SUBCOMMANDS } from "../../scripts/server-entry.ts";

const V6_PACKAGES = [
  "ai",
  "billing",
  "console-ui",
  "contracts",
  "db",
  "kernel",
  "payments",
  "providers",
  "runtime",
] as const;

const CORE_V6_PACKAGES = ["ai", "contracts", "db", "kernel", "providers", "runtime"] as const;

test("workspace dependencies remain strictly acyclic with zero legacy dual-track modules", async () => {
  const apps = (await readdir("apps")).filter((name) => !name.startsWith(".")).sort();
  expect(apps).toEqual([
    "console-api",
    "front-admin",
    "front-client",
    "gateway",
    "mock-providers",
    "worker",
  ]);

  const packages = (await readdir("packages")).filter((name) => !name.startsWith(".")).sort();
  for (const pkg of packages) {
    expect(V6_PACKAGES as readonly string[]).toContain(pkg);
  }
  for (const required of CORE_V6_PACKAGES) {
    expect(packages).toContain(required);
  }

  const allowed: Record<string, string[]> = {
    ai: [],
    kernel: ["ai", "ai/values"],
    contracts: ["kernel", "ai", "ai/values"],
    "console-ui": ["kernel", "ai/values", "contracts/public-inference", "contracts/console-types"],
    runtime: ["kernel", "contracts", "ai/values"],
    db: ["kernel", "contracts"],
    billing: ["kernel", "contracts", "db"],
    payments: ["kernel", "contracts", "db", "billing", "runtime"],
    providers: ["kernel", "contracts", "ai", "ai/values", "runtime"],
  };

  for (const name of packages) {
    const imports = allowed[name] ?? [];
    const root = `packages/${name}/src`;
    for await (const file of new Bun.Glob("**/*.{ts,tsx}").scan(root)) {
      const source = await Bun.file(`${root}/${file}`).text();
      for (const match of source.matchAll(/(?:from\s+|import\s*)["']@gateway\/([^"']+)/g)) {
        expect(imports, `${name}/${file} -> @gateway/${match[1]}`).toContain(match[1] ?? "");
      }
      expect(source).not.toMatch(
        /@gateway\/(?:ledger|plugin-engine|storage|core-client|plugin-host|plugin-sdk|adapters|protocol)/,
      );
      if (name === "kernel" && !file.includes("__test__/")) {
        expect(source, file).not.toMatch(/["']@gateway\/ai["']/);
        expect(source).not.toMatch(
          /(?:from\s*["'](?:node:|bun)|\b(?:fetch|setTimeout|setInterval|Bun|process)\b)/,
        );
      }
      if (name === "ai" && !file.includes("__test__/")) {
        expect(source, file).not.toMatch(/\b(?:conversation_v1|waiver_without_lookup)\b/);
        expect(source, file).not.toMatch(
          /\b(?:gemini-\d|claude-(?:sonnet|opus|haiku)|gpt-\d|o[134]-)/i,
        );
        expect(source, file).not.toMatch(
          /(?:api\.deepseek\.com|api\.openai\.com|api\.anthropic\.com|generativelanguage\.googleapis\.com|openrouter\.ai|api\.minimax\.)/i,
        );
      }
    }
  }

  const aiManifest = (await Bun.file("packages/ai/package.json").json()) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  expect(
    Object.keys({ ...aiManifest.dependencies, ...aiManifest.devDependencies }).filter((dep) =>
      dep.startsWith("@gateway/"),
    ),
  ).toEqual([]);

  const mock = (await Bun.file("apps/mock-providers/package.json").json()) as {
    dependencies: Record<string, string>;
  };
  expect(Object.keys(mock.dependencies)).toEqual(["hono"]);
});

test("apps keep strict responsibility boundaries and never reference legacy artifacts", async () => {
  const forbidden: Record<string, RegExp> = {
    "console-api":
      /@gateway\/(?:ledger|plugin-engine|gateway|worker|ai(?!\/(?:values|playground)$)|protocol|storage|core-client)/,
    gateway:
      /@gateway\/(?:console-api|payments|ledger|plugin-engine|storage|core-client|plugin-host|plugin-sdk|adapters)|drizzle-orm/,
    worker:
      /@gateway\/(?:console-api|gateway|payments|ledger|plugin-engine|ai(?!\/values$)|protocol|storage|core-client)|drizzle-orm/,
    "mock-providers": /@gateway\//,
    "front-admin":
      /@gateway\/(?!(?:kernel|ai\/values|ai\/playground|contracts\/public-inference|contracts\/console-types|console-ui(?:\/.+)?)$)/,
    "front-client":
      /@gateway\/(?!(?:kernel|ai\/values|ai\/playground|contracts\/public-inference|contracts\/console-types|console-ui(?:\/.+)?)$)/,
  };
  for (const [app, pattern] of Object.entries(forbidden)) {
    for await (const file of new Bun.Glob("**/*.{ts,tsx}").scan(`apps/${app}/src`)) {
      const source = await Bun.file(`apps/${app}/src/${file}`).text();
      for (const match of source.matchAll(/(?:from\s+|import\s*\(?\s*)["']([^"']+)["']/g)) {
        expect(match[1] ?? "", `${app}/${file}`).not.toMatch(pattern);
      }
    }
  }
});

test("admin and client frontend layers only depend on the layers below them", async () => {
  const forbidden: Record<string, RegExp> = {
    api: /^@\/(?:components|features|routes)(?:\/|$)/,
    lib: /^@\/(?:components|features|routes)(?:\/|$)/,
    hooks: /^@\/(?:features|routes)(?:\/|$)/,
    components: /^@\/(?:features|routes)(?:\/|$)/,
    "components/ui": /^@\/(?:api|features|routes|components\/(?!ui\/))/,
    features: /^@\/routes(?:\/|$)/,
  };
  for (const app of ["front-admin", "front-client"]) {
    for (const [layer, pattern] of Object.entries(forbidden)) {
      const root = `apps/${app}/src/${layer}`;
      if (layer === "components/ui" && !existsSync(root)) continue;
      const files = (await Array.fromAsync(new Bun.Glob("**/*.{ts,tsx}").scan(root))).filter(
        (file) => !file.includes("__test__/"),
      );
      expect(files.length, `${app}/${layer}`).toBeGreaterThan(0);
      for (const file of files) {
        const source = await Bun.file(`${root}/${file}`).text();
        for (const match of source.matchAll(/(?:from\s+|import\s*\(?\s*)["']([^"']+)["']/g)) {
          const specifier = match[1] ?? "";
          const target = specifier.startsWith(".")
            ? `@/${posix.join(layer, posix.dirname(file), specifier)}`
            : specifier;
          expect(target, `${app}/${layer}/${file}`).not.toMatch(pattern);
        }
      }
    }
  }

  for await (const file of new Bun.Glob("**/*.{ts,tsx}").scan("packages/console-ui/src/ui")) {
    if (file.includes("__test__/")) continue;
    const source = await Bun.file(`packages/console-ui/src/ui/${file}`).text();
    for (const match of source.matchAll(/(?:from\s+|import\s*\(?\s*)["']([^"']+)["']/g)) {
      const specifier = match[1] ?? "";
      expect(specifier, `console-ui/ui/${file}`).not.toMatch(/^@\//);
      if (specifier.startsWith(".")) {
        expect(
          posix.normalize(posix.join("ui", posix.dirname(file), specifier)),
          `console-ui/ui/${file}`,
        ).not.toMatch(/^(?:display|form|page|table|chrome)(?:\/|$)/);
      }
    }
  }
});

test("module unit tests stay colocated and private test code stays within its directory", async () => {
  const roots = ["scripts", "tests"];
  for (const workspace of ["apps", "packages"]) {
    for (const name of await readdir(workspace)) {
      if (await Bun.file(`${workspace}/${name}/package.json`).exists()) {
        roots.push(`${workspace}/${name}/src`);
      }
    }
  }
  const matches = new Bun.Glob("**/*.{ts,tsx}");
  const typescript = new Bun.Transpiler({ loader: "ts" });
  const tsx = new Bun.Transpiler({ loader: "tsx" });
  const violations = new Set<string>();
  for (const root of roots) {
    const files = await Array.fromAsync(matches.scan(root));
    expect(files.length, root).toBeGreaterThan(0);
    for (const path of files) {
      const file = `${root}/${path}`;
      const owner = privateTestDirectory(file);
      if (root !== "tests" && /\.(test|spec)\.tsx?$/.test(file) && !owner) violations.add(file);

      const source = await Bun.file(file).text();
      const parser = file.endsWith(".tsx") ? tsx : typescript;
      const imports = new Set(parser.scanImports(source).map(({ path: imported }) => imported));
      for (const match of source.matchAll(
        /\b(?:import|export)\s+(?:type\s+[^;"']*?|\{\s*type\s+[^;"']*?\})\s+from\s*["']([^"']+)["']/g,
      )) {
        if (match[1]) imports.add(match[1]);
      }
      for (const specifier of imports) {
        const target = resolveTestImport(file, specifier);
        const targetDirectory = privateTestDirectory(target);
        if (targetDirectory && owner !== targetDirectory) violations.add(`${file} → ${specifier}`);
      }
    }
  }
  expect([...violations].sort()).toEqual([]);
});

function privateTestDirectory(file: string): string | undefined {
  const boundary = (file + "/").indexOf("/__test__/");
  return boundary < 0 ? undefined : file.slice(0, boundary + "/__test__".length);
}

function resolveTestImport(file: string, specifier: string): string {
  if (specifier.startsWith(".")) return posix.join(posix.dirname(file), specifier);
  const app = file.match(/^apps\/[^/]+\/src\//)?.[0];
  if (app && specifier.startsWith("@/")) return posix.join(app, specifier.slice(2));
  const workspace = specifier.match(/^@gateway\/([^/]+)\/(.+)$/);
  if (workspace) return posix.join("packages", workspace[1]!, "src", workspace[2]!);
  return specifier;
}

test("database schema baseline has a checksummed single-owner manifest for every SQL migration", async () => {
  const root = "packages/db/src/";
  const manifest = (await Bun.file(`${root}migrations/manifest.json`).json()) as {
    migrations: { version: number; files: { path: string; checksum: string }[] }[];
  };
  expect(manifest.migrations.length).toBe(11);
  const reachable = new Set<string>();
  for (const entry of manifest.migrations.flatMap((m) => m.files)) {
    expect(reachable.has(entry.path)).toBe(false);
    reachable.add(entry.path);
    const source = await Bun.file(
      new URL(entry.path, new URL(`../../${root}migrate.ts`, import.meta.url)),
    ).text();
    expect(new Bun.CryptoHasher("sha256").update(source).digest("hex")).toBe(entry.checksum);
  }
  const sqlFiles = await Array.fromAsync(new Bun.Glob("**/*.sql").scan(root));
  expect(sqlFiles.map((p) => `./${p}`).sort()).toEqual([...reachable].sort());
  expect(Object.keys(EMBEDDED_MIGRATION_SOURCES).sort()).toEqual([...reachable].sort());
  for (const entry of manifest.migrations.flatMap((m) => m.files)) {
    const embedded = EMBEDDED_MIGRATION_SOURCES[entry.path];
    expect(embedded, `Missing embedded SQL for ${entry.path}`).toBeDefined();
    expect(new Bun.CryptoHasher("sha256").update(embedded!).digest("hex")).toBe(entry.checksum);
  }
  expect(await Bun.file("apps/console-api/src/db/migrations/manifest.json").exists()).toBe(false);
});

function extractCaddySiteBlock(caddy: string, header: string): string {
  const start = caddy.indexOf(`${header} {`);
  expect(start, `Missing Caddy site block: ${header}`).toBeGreaterThanOrEqual(0);
  const openBrace = caddy.indexOf("{", start + header.length);
  let depth = 0;
  for (let i = openBrace; i < caddy.length; i++) {
    if (caddy[i] === "{") depth += 1;
    else if (caddy[i] === "}") {
      depth -= 1;
      if (depth === 0) return caddy.slice(start, i + 1);
    }
  }
  throw new Error(`Unterminated Caddy site block: ${header}`);
}

test("deployment units match build script targets and enforce 3-subdomain isolation via Caddy", async () => {
  const build = await Bun.file("scripts/build.ts").text();
  const units: Record<string, Record<string, string[]>> = {};
  for await (const file of new Bun.Glob("*.service").scan("infra")) {
    const fields: Record<string, string[]> = {};
    for (const line of (await Bun.file(`infra/${file}`).text()).split("\n")) {
      const match = /^([A-Za-z]+)=(.*)$/.exec(line);
      if (match) (fields[match[1]!] ??= []).push(match[2]!);
    }
    units[file] = fields;
    const entry = /^\/opt\/super-token-gateway\/dist\/bin\/stg-server ([a-z-]+)(?:\s|$)/.exec(
      fields.ExecStart?.[0] ?? "",
    );
    expect(entry, `${file} ExecStart`).not.toBeNull();
    const subcommand = entry![1]!;
    expect(SERVER_SUBCOMMANDS as readonly string[]).toContain(subcommand);
    const source = `apps/${subcommand}/src/main.ts`;
    expect(await Bun.file(source).exists()).toBe(true);
    expect(build).toContain(`"${source}"`);
    expect(build).toContain(`"dist/bin/stg-server"`);
    expect(fields.User?.[0]).not.toBe("root");
    expect(fields.NoNewPrivileges).toEqual(["true"]);
    expect(fields.ProtectSystem).toEqual(["strict"]);
  }
  expect(Object.keys(units).sort()).toEqual([
    "console-api@.service",
    "gateway@.service",
    "worker.service",
  ]);
  for (const target of [
    "scripts/server-entry.ts",
    "dist/bin/stg-server",
    "apps/gateway/src/main.ts",
    "apps/worker/src/main.ts",
    "apps/console-api/src/main.ts",
    "apps/mock-providers/src/main.ts",
    "scripts/migrate.ts",
    "scripts/archive.ts",
    "packages/db/src/migrations",
    "front-client",
    "front-admin",
  ]) {
    expect(build).toContain(`"${target}"`);
  }
  expect(build).not.toMatch(
    /@gateway\/ledger|wasmtime|plugin-engine|console-migrate|trace-writer|verify-console-deployment/,
  );

  const dockerfile = await Bun.file("Dockerfile").text();
  expect(dockerfile).toContain("FROM alpine:3.21 AS runtime");
  expect(dockerfile).toContain("/app/dist/bin/stg-server");

  const compose = await Bun.file("docker-compose.yml").text();
  for (const subcommand of ["migrate", "gateway", "console-api", "worker", "mock-providers"]) {
    expect(compose).toContain(`"/app/dist/bin/stg-server", "${subcommand}"`);
  }
  expect(compose).toContain(`"/app/dist/bin/stg-server",\n          "healthcheck",`);
  expect(await Bun.file("infra/console.Caddyfile").exists()).toBe(false);
  expect(await Bun.file("infra/console.compose.yml").exists()).toBe(false);
  expect(await Bun.file("infra/docker-compose.yml").exists()).toBe(false);

  const caddy = await Bun.file("infra/Caddyfile").text();
  expect(caddy).not.toMatch(/\/internal|8081/);
  expect(caddy).not.toMatch(/pragma/i);

  const apiBlock = extractCaddySiteBlock(caddy, "{$STG_SCHEME:http}://api.{$STG_DOMAIN:localhost}");
  expect(apiBlock).toContain("/v1/*");
  expect(apiBlock).toContain("/v1beta/models/*");
  expect(apiBlock).toContain("gateway:8080");
  expect(apiBlock).toContain("flush_interval -1");
  expect(apiBlock).toMatch(/respond\s+"[^"]*"\s+404/);
  expect(apiBlock).not.toMatch(/\/api\/v1|\/admin\/v1|8092|8093/);

  const appBlock = extractCaddySiteBlock(caddy, "{$STG_SCHEME:http}://app.{$STG_DOMAIN:localhost}");
  expect(appBlock).toContain("/api/v1/*");
  expect(appBlock).toContain("console-api:8092");
  expect(appBlock).toContain("flush_interval -1");
  expect(appBlock).toContain("/srv/front-client");
  expect(appBlock).toMatch(/respond\s+"[^"]*"\s+404/);
  expect(appBlock).not.toMatch(/\/admin\/v1|8093/);

  const adminBlock = extractCaddySiteBlock(
    caddy,
    "{$STG_SCHEME:http}://admin.{$STG_DOMAIN:localhost}",
  );
  expect(adminBlock).toContain("/admin/v1/*");
  expect(adminBlock).toContain("console-api:8093");
  expect(adminBlock).toContain("flush_interval -1");
  expect(adminBlock).toContain("/srv/front-admin");
  expect(adminBlock).toMatch(/respond\s+"[^"]*"\s+404/);
  expect(adminBlock).not.toMatch(/\/api\/v1|8092/);
});

test("provider architecture eliminates hardcoded vendor enums and channel.kind switches", async () => {
  const baselineSql = await Bun.file("packages/db/src/migrations/0001_v6_baseline.sql").text();
  expect(baselineSql).not.toMatch(/CHECK\s*\(.*\bkind\b.*(?:IN|ANY).*'openai'/i);
  expect(baselineSql).toMatch(/provider_preset\s+TEXT\s+NOT NULL/i);

  const aiRoot = "packages/ai/src";
  const aiFiles = await Array.fromAsync(new Bun.Glob("**/*.ts").scan(aiRoot));
  expect(aiFiles).toContain("preview.ts");
  for (const file of aiFiles.filter((file) => !file.includes("__test__/"))) {
    const source = await Bun.file(`${aiRoot}/${file}`).text();
    expect(source, file).not.toMatch(/switch\s*\(\s*channel\.kind\s*\)/);
    expect(source, file).not.toMatch(
      /channel\.kind\s*===\s*["'](?:deepseek|ollama|openai|anthropic|gemini|azure|bedrock|vertex)["']/,
    );
    expect(source, file).not.toMatch(
      /\b(?:minimax|deepseek|media_dialect|base_resp|dsh_plugin_packages)\b/i,
    );
  }

  const resolveSource = await Bun.file("packages/providers/src/resolve.ts").text();
  expect(resolveSource).not.toMatch(/\b(?:minimax|deepseek)\b/i);

  const probeFile = Bun.file("apps/gateway/src/channel-probe.ts");
  if (await probeFile.exists()) {
    expect(await probeFile.text()).not.toMatch(
      /api\.deepseek\.com|application\/vnd\.amazon\.eventstream/i,
    );
  }
});

test("ai entry points export an explicit list in which every name has a production consumer", async () => {
  const testOnlyExports = new Set(["extractUsage"].map((name) => `@gateway/ai:${name}`));
  const manifest = (await Bun.file("packages/ai/package.json").json()) as {
    exports: Record<string, string>;
  };
  const reexportEntries = ["@gateway/ai", "@gateway/ai/values"];
  const exported = new Map<string, Set<string>>();
  for (const [subpath, target] of Object.entries(manifest.exports)) {
    const specifier = posix.join("@gateway/ai", subpath);
    const source = await Bun.file(posix.join("packages/ai", target)).text();
    expect(source, target).not.toMatch(/export\s*\*/);
    if (!reexportEntries.includes(specifier)) continue;
    const names = new Set<string>();
    for (const statement of source.split(/;\s*/).filter((part) => part.trim())) {
      const match = /^\s*export\s*\{([^}]*)\}\s*from\s*"\.\/[^"]+"\s*$/.exec(statement);
      expect(match, `${target}: ${statement.trim()}`).not.toBeNull();
      for (const raw of match![1]!.split(",")) {
        const name = raw.replace(/^\s*type\s+/, "").trim();
        if (name) names.add(name);
      }
    }
    exported.set(specifier, names);
  }
  expect([...exported.keys()].sort()).toEqual(reexportEntries);

  const consumers = { production: new Set<string>(), test: new Set<string>() };
  const importPattern =
    /import\s+(?:type\s+)?\{([^}]*)\}\s*from\s*["'](@gateway\/ai(?:\/values)?)["']/g;
  for (const pattern of [
    "apps/*/src/**/*.{ts,tsx}",
    "packages/*/src/**/*.{ts,tsx}",
    "tests/**/*.ts",
    "scripts/**/*.ts",
  ]) {
    for await (const file of new Bun.Glob(pattern).scan(".")) {
      if (file.startsWith("packages/ai/")) continue;
      const kind =
        file.startsWith("tests/") || file.includes("/__test__/") || /\.test\.tsx?$/.test(file)
          ? consumers.test
          : consumers.production;
      for (const [, names, specifier] of (await Bun.file(file).text()).matchAll(importPattern)) {
        for (const raw of names!.split(",")) {
          const name = raw
            .replace(/^\s*type\s+/, "")
            .split(/\s+as\s+/)[0]!
            .trim();
          if (name) kind.add(`${specifier}:${name}`);
        }
      }
    }
  }
  const all = [...exported].flatMap(([specifier, names]) =>
    Array.from(names, (name) => `${specifier}:${name}`),
  );
  expect(
    all.filter((name) => !consumers.production.has(name) && !testOnlyExports.has(name)),
  ).toEqual([]);
  expect(
    [...testOnlyExports].filter(
      (name) => !all.includes(name) || consumers.production.has(name) || !consumers.test.has(name),
    ),
  ).toEqual([]);
});

test("upstream request assembly stays in the ai package while signing stays in one gateway module", async () => {
  const executionPrimitive = /\b(?:prepareProviderPayload|renderEndpointUrl|applyAuthToRequest)\b/;
  const signerGlue = "apps/gateway/src/inference/ai.ts";
  const aiUsers = [];
  for await (const file of new Bun.Glob("packages/ai/src/**/*.ts").scan(".")) {
    if (executionPrimitive.test(await Bun.file(file).text())) aiUsers.push(file);
  }
  expect(aiUsers).toContain("packages/ai/src/plan.ts");
  expect(await Bun.file(signerGlue).text()).toMatch(/\bapplyAuthToRequest\b/);
  for await (const file of new Bun.Glob("apps/*/src/**/*.{ts,tsx}").scan(".")) {
    if (file.includes("/__test__/") || file === signerGlue) continue;
    expect(await Bun.file(file).text(), file).not.toMatch(executionPrimitive);
  }
});

test("provider and Playground entry points delegate to the shared request and response boundaries", async () => {
  for (const file of [
    "packages/ai/src/preview.ts",
    "packages/ai/src/probe.ts",
    "apps/gateway/src/inference/dispatch.ts",
  ]) {
    expect(await Bun.file(file).text(), file).toMatch(/\bprepareUpstreamRequest\s*\(/);
  }
  for (const file of [
    "packages/ai/src/preview.ts",
    "packages/ai/src/probe.ts",
    "apps/gateway/src/inference/attempt/response/unary.ts",
  ]) {
    const source = await Bun.file(file).text();
    expect(source, file).toMatch(/\binspectProviderUnaryResponse\s*\(/);
    expect(source, file).toMatch(/\bcreateProviderUnaryBody\s*\(/);
  }
  for (const app of ["front-admin", "front-client"]) {
    const file = `apps/${app}/src/features/playground/playground-page.tsx`;
    const source = await Bun.file(file).text();
    expect(source, file).toMatch(/\brunPlayground\s*\(/);
    expect(source, file).not.toMatch(
      /\b(?:readPlaygroundStream|readPlaygroundResponse|buildPlaygroundRequest)\s*\(|\.readableStream\b/,
    );
    const http = `apps/${app}/src/api/http.ts`;
    expect(await Bun.file(http).text(), http).toMatch(/\bpostPlaygroundRequest\s*\(/);
  }
});

test("client protocol event names and body fields are handled in the ai package and never in application source", async () => {
  const protocolName =
    /["'`](?:response\.[a-z_]+(?:\.[a-z_]+)*|message_(?:start|delta|stop)|content_block_(?:start|delta|stop)|chat\.completion\.chunk|text_completion)["'`]/;
  const protocolField =
    /\.(?:reasoning_effort|output_config|thinking|thinkingConfig|thinking_config|thinkingBudget|thinking_budget|thinkingLevel|thinking_level|generationConfig|generation_config|budget_tokens|systemInstruction|choices|tool_calls)\b/;
  const aiFiles = [];
  for await (const file of new Bun.Glob("packages/ai/src/protocol/*.ts").scan(".")) {
    if (protocolName.test(await Bun.file(file).text())) aiFiles.push(file);
  }
  expect(aiFiles).toEqual(
    expect.arrayContaining([
      "packages/ai/src/protocol/review-stream.ts",
      "packages/ai/src/protocol/review-responses-stream.ts",
      "packages/ai/src/protocol/playground.ts",
    ]),
  );
  for (const app of ["gateway", "console-api", "worker", "front-admin", "front-client"]) {
    for await (const file of new Bun.Glob(`apps/${app}/src/**/*.{ts,tsx}`).scan(".")) {
      if (file.includes("/__test__/")) continue;
      const source = await Bun.file(file).text();
      expect(source, file).not.toMatch(protocolName);
      if (app === "gateway" || app === "console-api" || app === "worker") {
        expect(source, file).not.toMatch(protocolField);
      }
    }
  }
});

test("public inference paths are defined once in contracts and never hardcoded in Gateway or Console source", async () => {
  const hardcoded = new RegExp(
    `["'\`}](?:${Object.values(publicInferencePaths)
      .map((path) => path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join("|")})(?=["'\`\\s?])`,
  );
  for (const app of ["gateway", "console-api"]) {
    for await (const file of new Bun.Glob(`apps/${app}/src/**/*.ts`).scan(".")) {
      if (file.includes("/__test__/")) continue;
      expect(await Bun.file(file).text(), file).not.toMatch(hardcoded);
    }
  }
});

test("inference stages are acyclic and ledger writes and identity reads have designated owners", async () => {
  const root = "apps/gateway/src";
  const stages = await Array.fromAsync(new Bun.Glob("inference/**/*.ts").scan(root));
  const files = ["proxy.ts", ...stages];
  const graph = new Map<string, string[]>();
  for (const file of files) {
    const source = await Bun.file(`${root}/${file}`).text();
    const dependencies = [...source.matchAll(/from ["'](\.{1,2}\/[^"']+\.ts)["']/g)].map((match) =>
      posix.normalize(posix.join(posix.dirname(file), match[1]!)),
    );
    for (const dependency of dependencies) {
      expect(dependency, file).not.toMatch(/^(?:app|index|proxy)\.ts$/);
    }
    if (file !== "inference/accounting.ts") {
      expect(source, file).not.toMatch(
        /\bledger\s*\.\s*(?:acquireHold|switchSupplierAttempt|rememberProviderRequestId|commitTerminal|releaseHold|markUnknown)\s*\(/,
      );
    }
    if (file !== "inference/request-identity.ts") {
      expect(source, file).not.toMatch(/\bledger\s*\.\s*findIdempotentHold\s*\(/);
    }
    graph.set(file, dependencies);
  }

  const checked = new Set<string>();
  const visiting = new Set<string>();
  function visit(file: string) {
    if (checked.has(file)) return;
    expect(visiting.has(file), `Cyclic inference dependency involving ${file}`).toBe(false);
    visiting.add(file);
    for (const dependency of graph.get(file) ?? []) visit(dependency);
    visiting.delete(file);
    checked.add(file);
  }
  for (const file of graph.keys()) visit(file);
});

test("security headers are fail-closed via @gateway/runtime and public route tables have a single source of truth", async () => {
  const consoleApp = await Bun.file("apps/console-api/src/app.ts").text();
  const gatewayApp = await Bun.file("apps/gateway/src/app.ts").text();
  const openapiScript = await Bun.file("scripts/openapi.ts").text();
  const caddy = await Bun.file("infra/Caddyfile").text();

  expect(consoleApp).toMatch(/\bapplyApiSecurityHeaders\s*\(/);
  expect(gatewayApp).toMatch(/\bapplyApiSecurityHeaders\s*\(/);
  expect(consoleApp).not.toMatch(/["'`]pragma["'`]/i);
  expect(gatewayApp).not.toMatch(/["'`]pragma["'`]/i);
  expect(caddy).not.toMatch(/pragma/i);
  expect(consoleApp).not.toMatch(/\.startsWith\s*\(\s*["'`]\/api\/v1\//);

  expect(consoleApp).toMatch(/\bisPublicAdminRoute\s*\(/);
  expect(consoleApp).not.toMatch(/\/admin\/v1\/(?:auth\/login|quickstart\/(?:status|bootstrap))/);
  expect(openapiScript).toMatch(/\bPUBLIC_ADMIN_ROUTES\b/);
  expect(openapiScript).not.toMatch(
    /["'`][A-Z]+\s+\/admin\/v1\/(?:auth\/login|quickstart\/(?:status|bootstrap))["'`]/,
  );

  expect(consoleApp).toMatch(/\bisPublicClientRoute\s*\(/);
  expect(openapiScript).toMatch(/\bPUBLIC_CLIENT_ROUTES\b/);
  expect(openapiScript).not.toMatch(
    /["'`][A-Z]+\s+\/api\/v1\/auth\/(?:login|register|oauth|password-reset|verify-email)["'`]/,
  );
});

function parseExampleEnvFile(raw: string): Record<string, string> {
  const parsed: Record<string, string> = {};
  for (const rawLine of raw.split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIndex = line.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (key === "ENCRYPTION_KEYS" && value.includes("CHANGE_ME")) {
      value = `v1:${"a".repeat(64)}`;
    }
    parsed[key] = value;
  }
  return parsed;
}

test("production example env files boot gateway, console-api, and worker configs cleanly under NODE_ENV=production", async () => {
  const [gatewayRaw, consoleRaw, workerRaw] = await Promise.all([
    Bun.file("infra/gateway.example.env").text(),
    Bun.file("infra/console.example.env").text(),
    Bun.file("infra/worker.example.env").text(),
  ]);

  const gatewayEnv = parseExampleEnvFile(gatewayRaw);
  const consoleEnv = parseExampleEnvFile(consoleRaw);
  const workerEnv = parseExampleEnvFile(workerRaw);

  expect(gatewayEnv.NODE_ENV).toBe("production");
  expect(consoleEnv.NODE_ENV).toBe("production");
  expect(workerEnv.NODE_ENV).toBe("production");

  const gatewayConfig = loadGatewayConfig({ ...gatewayEnv, NODE_ENV: "production" });
  expect(gatewayConfig.port).toBe(8080);
  expect(gatewayConfig.encryptionKeyring.activeKid).toBe("v1");
  expect(gatewayConfig.allowPrivateUpstream).toBe(false);

  const consoleConfig = loadConsoleConfig({ ...consoleEnv, NODE_ENV: "production" });
  expect(consoleConfig.clientPort).toBe(8092);
  expect(consoleConfig.adminPort).toBe(8093);
  expect(consoleConfig.insecureLocalDev).toBe(false);
  expect(consoleConfig.encryptionKeyring.activeKid).toBe("v1");
  expect(consoleConfig.alertSigningSecret.length).toBeGreaterThan(0);

  const workerConfig = loadWorkerConfig({ ...workerEnv, NODE_ENV: "production" });
  expect(workerConfig.port).toBe(8082);
  expect(workerConfig.encryptionKeyring?.activeKid).toBe("v1");
  expect(workerConfig.alertSigningSecret.length).toBeGreaterThan(0);
});

test("DI wiring modules stay free of domain SQL and cross-service pricing hydration lives in @gateway/kernel", async () => {
  const depsSource = await Bun.file("apps/console-api/src/deps.ts").text();
  expect(depsSource).not.toMatch(
    /\b(?:INSERT\s+INTO|UPDATE\s+public\.|DELETE\s+FROM|SELECT\s+[\s\S]{0,120}\bFROM\s+public\.)/i,
  );

  for (const file of [
    "apps/console-api/src/pricing-compiler.ts",
    "apps/console-api/src/pricing-simulator.ts",
    "apps/gateway/src/pricing.ts",
    "apps/gateway/src/pricing-loader.ts",
    "apps/gateway/src/snapshot-parse.ts",
    "apps/worker/src/pricing-sync-job.ts",
  ]) {
    const source = await Bun.file(file).text();
    expect(source, file).toMatch(/from\s+["']@gateway\/kernel["']/);
  }
});

function extractCodeMessageKeys(source: string, required = true): Set<string> {
  const markers = [
    "export const BASE_CODE_MESSAGES",
    "const codeMessages",
    "const extraCodeMessages",
    "createApiErrorHelpers(",
  ];
  const keys = new Set<string>();
  let matchedAny = false;
  for (const marker of markers) {
    const start = source.indexOf(marker);
    if (start < 0) continue;
    const open = source.indexOf("{", start);
    let depth = 0;
    let end = -1;
    for (let i = open; open >= 0 && i < source.length; i++) {
      if (source[i] === "{") depth += 1;
      else if (source[i] === "}" && --depth === 0) {
        end = i;
        break;
      }
    }
    if (end <= open) continue;
    matchedAny = true;
    for (const m of source.slice(open + 1, end).matchAll(/^\s*([a-z0-9_]+)\s*:/gm)) {
      if (m[1]) keys.add(m[1]);
    }
  }
  if (required) expect(matchedAny).toBe(true);
  return keys;
}

async function collectRouteGatewayErrorCodes(files: readonly string[]): Promise<string[]> {
  const codes = new Set<string>();
  for (const file of files) {
    const source = await Bun.file(`apps/console-api/src/routes/${file}`).text();
    for (const match of source.matchAll(
      /new\s+(?:Detailed)?GatewayError\(\s*\d+\s*,\s*["']([a-z0-9_]+)["']/g,
    )) {
      codes.add(match[1]!);
    }
  }
  return [...codes].sort();
}

test("console-api route error codes stay aligned across frontends and shared stg lint plugin is wired everywhere", async () => {
  const routeFiles = (await readdir("apps/console-api/src/routes"))
    .filter((file) => file.endsWith(".ts"))
    .sort();
  const shared = (file: string) =>
    file === "auth-account.ts" || file === "enterprise-applications.ts";
  const clientRouteFiles = routeFiles.filter((file) => file.startsWith("client-") || shared(file));
  const adminRouteFiles = routeFiles.filter((file) => file.startsWith("admin-") || shared(file));

  const [accountErrorCodes, clientBackendCodes, adminBackendCodes, baseApi, clientApi, adminApi] =
    await Promise.all([
      collectRouteGatewayErrorCodes(["auth-account.ts"]),
      collectRouteGatewayErrorCodes(clientRouteFiles),
      collectRouteGatewayErrorCodes(adminRouteFiles),
      Bun.file("packages/console-ui/src/lib/api-error.ts").text(),
      Bun.file("apps/front-client/src/lib/api-error.ts").text(),
      Bun.file("apps/front-admin/src/lib/api-error.ts").text(),
    ]);

  const baseMapped = extractCodeMessageKeys(baseApi, true);
  const clientMapped = new Set([...baseMapped, ...extractCodeMessageKeys(clientApi, false)]);
  const adminMapped = new Set([...baseMapped, ...extractCodeMessageKeys(adminApi, false)]);

  expect(accountErrorCodes.length).toBeGreaterThanOrEqual(5);
  for (const code of accountErrorCodes) {
    expect(clientMapped.has(code), `front-client missing account code ${code}`).toBe(true);
    expect(adminMapped.has(code), `front-admin missing account code ${code}`).toBe(true);
  }

  const clientExemptCodes = new Set(["client_aborted", "invalid_request"]);
  const adminExemptCodes = new Set([
    "duplicate_pending_application",
    "enterprise_self_service_disabled",
    "invalid_task_id",
    "too_many_pending_applications",
  ]);

  const unmappedClient = clientBackendCodes.filter(
    (code) => !clientExemptCodes.has(code) && !clientMapped.has(code),
  );
  const unmappedAdmin = adminBackendCodes.filter(
    (code) => !adminExemptCodes.has(code) && !adminMapped.has(code),
  );
  expect(unmappedClient, "Unmapped client route GatewayError codes").toEqual([]);
  expect(unmappedAdmin, "Unmapped admin route GatewayError codes").toEqual([]);
  expect(clientBackendCodes.filter((code) => clientMapped.has(code)).length).toBeGreaterThanOrEqual(
    59,
  );
  expect(adminBackendCodes.filter((code) => adminMapped.has(code)).length).toBeGreaterThanOrEqual(
    76,
  );

  const oxlintConfig = (await Bun.file(".oxlintrc.json").json()) as {
    jsPlugins?: string[];
    rules?: Record<string, unknown>;
  };
  expect(oxlintConfig.jsPlugins).toContain("./scripts/lint-stg-plugin.mjs");
  for (const rule of [
    "stg/no-comments",
    "stg/no-direct-security-headers",
    "stg/no-cjk-locale-regex",
    "stg/no-backend-cjk-literal",
    "stg/no-duplicate-shared-helpers",
  ]) {
    expect(oxlintConfig.rules?.[rule], rule).toBe("error");
  }

  for (const eslintFile of [
    "packages/console-ui/eslint.config.js",
    "apps/front-admin/eslint.config.js",
    "apps/front-client/eslint.config.js",
  ]) {
    const source = await Bun.file(eslintFile).text();
    expect(source, eslintFile).toContain("../../scripts/lint-stg-plugin.mjs");
    expect(source, eslintFile).toContain("'stg/no-comments': 'error'");
    expect(source, eslintFile).toContain("'stg/no-error-message-sniffing': 'error'");
  }
});
