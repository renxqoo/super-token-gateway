import { expect, test } from "bun:test";
import { readdir } from "node:fs/promises";
import { posix } from "node:path";
import { publicInferencePaths } from "@gateway/contracts";

test("workspace dependencies remain strictly acyclic with zero legacy dual-track modules", async () => {
  const apps = (await readdir("apps")).filter((name) => !name.startsWith(".")).sort();
  expect(apps).toEqual([
    "console-api",
    "front-admin",
    "front-client",
    "gateway",
    "mock-providers",
    "ops-cli",
    "worker",
  ]);

  const packages = (await readdir("packages")).filter((name) => !name.startsWith(".")).sort();
  expect(packages).toEqual(["ai", "contracts", "kernel", "ledger", "plugin-engine", "runtime"]);

  const allowed: Record<string, string[]> = {
    kernel: ["ai", "ai/values"],
    contracts: ["kernel", "ai", "ai/values"],
    runtime: ["kernel", "contracts", "ai/values"],
    ledger: ["kernel", "ai", "ai/values"],
    "plugin-engine": ["contracts", "ledger", "ai", "ai/values"],
    ai: [],
  };

  for (const [name, imports] of Object.entries(allowed)) {
    const root = `packages/${name}/src`;
    for await (const file of new Bun.Glob("**/*.ts").scan(root)) {
      const source = await Bun.file(`${root}/${file}`).text();
      for (const match of source.matchAll(/(?:from\s+|import\s*)["']@gateway\/([^"']+)/g)) {
        expect(imports).toContain(match[1] ?? "");
      }
      expect(source).not.toMatch(
        /@gateway\/(?:storage|core-client|plugin-host|plugin-sdk|adapters|protocol)/,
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
    "ops-cli":
      /@gateway\/(?:gateway|worker|console-api|ledger|plugin-engine|runtime|kernel|ai|storage|core-client)/,
    "console-api":
      /@gateway\/(?:ledger|gateway|worker|ai(?!\/(?:values|playground)$)|plugin-engine(?!\/operations$)|protocol|runtime|storage|core-client)/,
    gateway:
      /@gateway\/(?:console-api|storage|core-client|plugin-host|plugin-sdk|adapters)|drizzle-orm/,
    worker:
      /@gateway\/(?:console-api|gateway|ai(?!\/values$)|protocol|plugin-engine(?!\/operations$)|storage|core-client)|drizzle-orm/,
    "mock-providers": /@gateway\//,
    "front-admin":
      /@gateway\/(?!(?:kernel|ai\/values|ai\/playground|contracts\/(?:public-inference|request-reservation-policy|supplier-receipt-review|wallet-transfers))$)/,
    "front-client":
      /@gateway\/(?!(?:kernel|ai\/values|ai\/playground|contracts\/public-inference)$)/,
  };
  for (const [app, pattern] of Object.entries(forbidden)) {
    for await (const file of new Bun.Glob("**/*.{ts,tsx}").scan(`apps/${app}/src`)) {
      const source = await Bun.file(`apps/${app}/src/${file}`).text();
      for (const match of source.matchAll(/(?:from\s+|import\s*\(?\s*)["']([^"']+)["']/g)) {
        expect(match[1] ?? "").not.toMatch(pattern);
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

test("ledger schema baseline has a checksummed single-owner manifest for every SQL and data migration", async () => {
  const root = "packages/ledger/src/";
  const manifest = (await Bun.file(`${root}migrations/manifest.json`).json()) as {
    migrations: { version: number; files: { path: string; checksum: string }[] }[];
  };
  const reachable = new Set<string>();
  for (const entry of manifest.migrations.flatMap((m) => m.files)) {
    expect(reachable.has(entry.path)).toBe(false);
    reachable.add(entry.path);
    const source = await Bun.file(
      new URL(entry.path, new URL(`../../${root}database.ts`, import.meta.url)),
    ).text();
    expect(new Bun.CryptoHasher("sha256").update(source).digest("hex")).toBe(entry.checksum);
  }
  const migrations = [
    ...(await Array.fromAsync(new Bun.Glob("**/*.sql").scan(root))),
    ...(await Array.fromAsync(new Bun.Glob("migrations/**/*.ts").scan(root))),
  ];
  expect(migrations.map((p) => `./${p}`).sort()).toEqual([...reachable].sort());
});

test("console-api schema baseline has checksummed single-owner manifest and matches disk SQL", async () => {
  const root = "apps/console-api/src/db/";
  const manifest = (await Bun.file(`${root}migrations/manifest.json`).json()) as {
    migrations: { version: number; path: string; checksum: string }[];
  };
  const reachable = new Set<string>();
  for (const entry of manifest.migrations) {
    expect(reachable.has(entry.path)).toBe(false);
    reachable.add(entry.path);
    const source = await Bun.file(
      new URL(entry.path, new URL(`../../${root}migrate.ts`, import.meta.url)),
    ).text();
    expect(new Bun.CryptoHasher("sha256").update(source).digest("hex")).toBe(entry.checksum);
  }
  const sqlFiles = await Array.fromAsync(new Bun.Glob("**/*.sql").scan(root));
  expect(sqlFiles.map((p) => `./${p}`).sort()).toEqual([...reachable].sort());
});

test("deployment units match build script targets and expose zero internal admin routes via Caddy", async () => {
  const build = await Bun.file("scripts/build.ts").text();
  const units: Record<string, Record<string, string[]>> = {};
  for await (const file of new Bun.Glob("*.service").scan("infra")) {
    const fields: Record<string, string[]> = {};
    for (const line of (await Bun.file(`infra/${file}`).text()).split("\n")) {
      const match = /^([A-Za-z]+)=(.*)$/.exec(line);
      if (match) (fields[match[1]!] ??= []).push(match[2]!);
    }
    units[file] = fields;
    const entry =
      /^\/usr\/local\/bin\/bun (?:--no-env-file )?(dist\/([a-z-]+)\/([a-z-]+)\.js)(?:\s|$)/.exec(
        fields.ExecStart?.[0] ?? "",
      );
    expect(entry).not.toBeNull();
    const source = `apps/${entry![2]}/src/${entry![3]}.ts`;
    expect(await Bun.file(source).exists()).toBe(true);
    expect(build).toContain(`"${source}"`);
    expect(build).toContain(`"dist/${entry![2]}"`);
    expect(fields.User?.[0]).not.toBe("root");
    expect(fields.NoNewPrivileges).toEqual(["true"]);
    expect(fields.ProtectSystem).toEqual(["strict"]);
  }
  expect(Object.keys(units).sort()).toEqual([
    "console-api@.service",
    "gateway@.service",
    "worker.service",
  ]);
  const caddy = await Bun.file("infra/Caddyfile").text();
  expect(caddy).not.toMatch(/\/internal|\/admin|8081|8093/);
  expect(caddy).toContain("/v1/chat/completions");
  expect(caddy).toContain("flush_interval -1");
  const consoleCaddy = await Bun.file("infra/console.Caddyfile").text();
  const clientPaths = consoleCaddy
    .match(/^\s*@console_client\s+path\s+([^\n]+)$/m)?.[1]
    ?.trim()
    .split(/\s+/)
    .sort();
  expect(clientPaths).toEqual([
    "/",
    "/activate",
    "/api/v1/*",
    "/join",
    "/livez",
    "/portal.css",
    "/portal.js",
    "/readyz",
  ]);
  expect(consoleCaddy).not.toMatch(/\/internal|\/admin|8093/);
  const consoleCompose = await Bun.file("infra/console.compose.yml").text();
  expect(consoleCompose).toMatch(/127\.0\.0\.1:.*:8092/);
  expect(consoleCompose).toMatch(/127\.0\.0\.1:.*:8093/);
});

test("G7.1 provider plugin architecture eliminates hardcoded vendor enums and channel.kind switches", async () => {
  const baselineSql = await Bun.file(
    "packages/ledger/src/migrations/0000_billing_accounts.sql",
  ).text();
  expect(baselineSql).not.toMatch(/CHECK\s*\(.*\bkind\b.*(?:IN|ANY).*'openai'/i);
  expect(baselineSql).toMatch(
    /FOREIGN KEY \(provider_plugin_id\) REFERENCES public\.plugins\(id\)/,
  );
  expect(baselineSql).toMatch(/adapter_config jsonb DEFAULT '{}'::jsonb NOT NULL/);
  expect(baselineSql).toMatch(/adapter_overrides jsonb DEFAULT '{}'::jsonb NOT NULL/);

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

  const resolveSource = await Bun.file("packages/plugin-engine/src/providers/resolve.ts").text();
  expect(resolveSource).not.toMatch(/\b(?:minimax|deepseek)\b/i);

  const probeSource = await Bun.file("apps/gateway/src/channel-probe.ts").text();
  expect(probeSource).not.toMatch(/api\.deepseek\.com|application\/vnd\.amazon\.eventstream/i);

  const root = "apps/gateway/src";
  const internalFiles = new Bun.Glob("internal-*.ts");
  for await (const file of internalFiles.scan(root)) {
    const source = await Bun.file(`${root}/${file}`).text();
    expect(source, file).not.toMatch(/channelKindEnum/);
    expect(source, file).not.toMatch(/kind\s*===\s*["'](?:azure|bedrock|vertex)["']/);
  }
});

test("ai entry points export an explicit list in which every name has a production consumer", async () => {
  const testOnlyExports = new Set(
    [
      "applyBodyTransforms",
      "backfillMissingReasoningOnToolTurns",
      "capKnownOutput",
      "createProviderMediaStream",
      "estimateTextGeminiInput",
      "estimateTextInputForProtocol",
      "estimateTextMessagesInput",
      "estimateTextResponsesInput",
      "extractUsage",
      "extractUsageAliases",
      "getProviderStreamFraming",
      "mergeAdapterOverrides",
      "mergeOverridesForResolved",
      "observePlaintext",
      "renderEndpointUrl",
      "StreamTranslator",
      "stripCustomToolType",
      "upstreamProtocolFor",
      "validateProviderPayload",
    ].map((name) => `@gateway/ai:${name}`),
  );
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
    "packages/*/src/**/*.ts",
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

test("upstream request assembly stays in the ai package while WASM hooks and signing are assembled in one gateway module each", async () => {
  const executionPrimitive =
    /\b(?:prepareProviderPayload|prepareWasmProviderPayload|renderEndpointUrl|createWasmProviderHooks|applyAuthToRequest)\b/;
  const signerGlue = "apps/gateway/src/inference/ai.ts";
  const hooksGlue = "apps/gateway/src/inference/provider-binding.ts";
  const aiUsers = [];
  for await (const file of new Bun.Glob("packages/ai/src/**/*.ts").scan(".")) {
    if (executionPrimitive.test(await Bun.file(file).text())) aiUsers.push(file);
  }
  expect(aiUsers).toContain("packages/ai/src/plan.ts");
  expect(await Bun.file(signerGlue).text()).toMatch(/\bapplyAuthToRequest\b/);
  expect(await Bun.file(hooksGlue).text()).toMatch(/\bcreateWasmProviderHooks\b/);
  for await (const file of new Bun.Glob("apps/*/src/**/*.{ts,tsx}").scan(".")) {
    if (file.includes("/__test__/") || file === signerGlue || file === hooksGlue) continue;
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
