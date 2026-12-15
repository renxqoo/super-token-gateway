import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { geminiModelRoutePrefixes, publicInferencePaths } from "@gateway/contracts";
import {
  createDefaultConfig,
  createLocalHostExecutor,
  generateInitialSecrets,
  renderCaddyfile,
  resolveStgPaths,
  setConfigKeyOnObject,
  stgConfigSchema,
  type HostExecutor,
} from "../index.ts";
import { validateConfigAndSecretsCompatibility } from "../core/config/secrets.ts";
import { parseYaml, stringifyYaml } from "../core/config/yaml.ts";
import {
  validateSshHost,
  validateSshIdentityFile,
  validateSshUser,
} from "../core/host/executor.ts";
import { runSystemDoctor } from "../core/observe/status.ts";
import { assertSafeArchiveEntryPath } from "../core/release/signing.ts";
import {
  applyDatabaseRolesAndLogins,
  backupIdSchema,
  buildRoleLoginSql,
  createDatabaseBackup,
  ensureDatabasesExist,
  validateBackupId,
} from "../core/services/db.ts";
import { parseSshTarget } from "../tools/deploy-relay.ts";

function makeRng(seed: number) {
  let state = seed >>> 0;
  return {
    next(): number {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state / 0x1_0000_0000;
    },
    int(min: number, max: number): number {
      return min + Math.floor(this.next() * (max - min + 1));
    },
    bool(): boolean {
      return this.next() < 0.5;
    },
    pick<T>(items: readonly T[]): T {
      return items[Math.floor(this.next() * items.length)]!;
    },
  };
}

describe("property-based invariants: YAML bijection, SQL safety, and containment", () => {
  test("property I1: YAML stringify/parse is a lossless bijection across adversarial scalars and StgConfig (seed 0x1001)", () => {
    const rng = makeRng(0x1001);
    const adversarialScalars = [
      "",
      " ",
      "  leading",
      "trailing  ",
      "true",
      "false",
      "TRUE",
      "False",
      "yes",
      "no",
      "on",
      "off",
      "null",
      "NULL",
      "~",
      "0",
      "12345",
      "-42",
      "3.14159",
      "1e5",
      "1E-5",
      "0x10",
      "0xdeadbeef",
      "0o77",
      "0b1010",
      ".inf",
      "-.inf",
      "+.inf",
      ".nan",
      ".NaN",
      "- foo",
      "---",
      "...",
      "a: b",
      "foo # bar",
      "[1, 2]",
      "{a: 1}",
      "line1\nline2",
      "tab\there",
      "cr\rhere",
      "nul\x00byte",
      "quote\"and'single",
      "back\\slash",
      "中文字符",
      "2026-12-15",
      "127.0.0.1",
      "api.example.com",
    ];

    for (const s of adversarialScalars) {
      const payload = { value: s, arr: [s, "ok"], nested: { inner: s } };
      expect(parseYaml(stringifyYaml(payload)), `scalar=${JSON.stringify(s)}`).toEqual(payload);
    }

    const alphabet = [
      "a",
      "0",
      "x",
      "e",
      "-",
      ".",
      ":",
      "#",
      " ",
      '"',
      "'",
      "\\",
      "\n",
      "\t",
      "\x00",
      "中",
      "~",
      "{",
      "[",
    ];
    for (let i = 0; i < 120; i++) {
      let s = "";
      const len = rng.int(0, 18);
      for (let j = 0; j < len; j++) s += rng.pick(alphabet);
      const obj = {
        s,
        n: rng.int(-100000, 100000),
        b: rng.bool(),
        list: [s, rng.pick(adversarialScalars)],
        sub: { key: s, emptyArr: [] as string[] },
      };
      expect(parseYaml(stringifyYaml(obj)), `iter=${i}`).toEqual(obj);
    }

    const numericStrings = ["12345", "0x10", "0o77", "1e5", "true", "false", ".inf", "stg-01"];
    for (const ns of numericStrings) {
      const cfg = createDefaultConfig({ profile: "production", mode: "standalone" });
      const { next } = setConfigKeyOnObject(cfg, "redis.namespace", ns);
      expect(next.redis.namespace).toBe(ns);
      expect(stgConfigSchema.parse(parseYaml(stringifyYaml(next)))).toEqual(next);
    }

    const withOpt = createDefaultConfig({ profile: "production", mode: "standalone" });
    withOpt.postgres.ca_cert = "/etc/ssl/pg.crt";
    withOpt.release.mirror_url = "https://mirror.example.com";
    const unsetCa = setConfigKeyOnObject(withOpt, "postgres.ca_cert", "null");
    expect(unsetCa.next.postgres.ca_cert).toBeUndefined();
    expect(unsetCa.nextValue).toBeUndefined();
    const unsetMirror = setConfigKeyOnObject(unsetCa.next, "release.mirror_url", "null");
    expect(unsetMirror.next.release.mirror_url).toBeUndefined();
    const unsetDefaulted = setConfigKeyOnObject(unsetMirror.next, "gateway.port", "null");
    expect(unsetDefaulted.next.gateway.port).toBe(8080);
    expect(unsetDefaulted.nextValue).toBe(8080);
    for (let i = 0; i < 20; i++) {
      expect(() => setConfigKeyOnObject(withOpt, `gateway.nonexistent_${i}`, "null")).toThrow(
        /Unknown config key/,
      );
    }
    expect(() => setConfigKeyOnObject(withOpt, "gateway.toString", "null")).toThrow(
      /Unknown config key/,
    );

    const badSentinels = [
      { urls: [], master: "mymaster" },
      { urls: ["http://10.0.0.1:26379"], master: "mymaster" },
      { urls: ["redis://10.0.0.1:26379", "redis://10.0.0.1:26379"], master: "mymaster" },
      { urls: ["redis://10.0.0.1:26379"], master: "bad master!" },
    ];
    for (const s of badSentinels) {
      expect(
        () =>
          createDefaultConfig({
            profile: "evaluation",
            mode: "standalone",
            redisMode: "sentinel",
            redisSentinelUrls: s.urls,
            redisSentinelMaster: s.master,
          }),
        JSON.stringify(s),
      ).toThrow();
    }
  });

  test("symptom: doctor formats config/secret compatibility issues without [object Object]", async () => {
    const cfg = createDefaultConfig({ profile: "production", mode: "standalone" });
    cfg.console.self_service_billing_unit = "POINTS";
    cfg.console.points_checkout_url = "https://pay.example.com/checkout";
    const { secrets } = generateInitialSecrets();
    const local = createLocalHostExecutor();
    const fakeHost: HostExecutor = {
      ...local,
      async probeTcp() {
        return false;
      },
      async exists() {
        return false;
      },
      async exec() {
        return { exitCode: 1, stdout: "", stderr: "" };
      },
    };
    const report = await runSystemDoctor({
      host: fakeHost,
      paths: resolveStgPaths(),
      config: cfg,
      secrets,
    });
    const compat = report.checks.find((c) => c.id === "config.secrets_compatibility");
    expect(compat?.ok).toBe(false);
    expect(compat?.message).toContain("secrets.console_points_payment_token");
    expect(compat?.message).not.toContain("[object Object]");
  });

  test("property I3: SQL role passwords are immune to injection and credentials never appear in psql/pg_dump argv (seed 0x3003)", async () => {
    const rng = makeRng(0x3003);
    const fragments = [
      "$$",
      "$stg_role_cfg$",
      "$tag$",
      "'",
      '"',
      "\\",
      "; DROP TABLE billing_holds; --",
      "\n",
      "\r",
      "\t",
      "%L",
      "%I",
      "%s",
      "UNION SELECT",
      "密码🔐",
      "aB3_!",
    ];

    for (let i = 0; i < 150; i++) {
      let pw = "";
      const pieces = rng.int(3, 8);
      for (let j = 0; j < pieces; j++) pw += rng.pick(fragments);
      const pairs: Array<[string, string, string]> = [
        ["stg_data_app", pw, "stg_data"],
        ["stg_control_app", `${pw}-ctrl`, "stg_control"],
        ["stg_worker_app", `${pw}-wk`, "stg_worker"],
        ["stg_audit_app", `${pw}-aud`, "stg_audit"],
        ["stg_console_app", `${pw}-con`, "stg_console"],
      ];
      for (const [login, pass, role] of pairs) {
        const sql = buildRoleLoginSql(login, pass, role);
        expect(sql).not.toContain("DROP TABLE");
        expect(sql).not.toContain("UNION SELECT");
        const match = /decode\('([A-Za-z0-9+/=]+)', 'base64'\)/.exec(sql);
        expect(match).not.toBeNull();
        expect(Buffer.from(match![1]!, "base64").toString("utf8")).toBe(pass);
      }
    }

    const root = await mkdtemp(join(tmpdir(), "stg-pg-argv-prop-"));
    try {
      const paths = resolveStgPaths({
        optDir: join(root, "opt"),
        etcDir: join(root, "etc"),
        varDir: join(root, "var"),
      });
      await Bun.write(join(paths.optDir, "active", "gateway", "roles.sql"), "SELECT 1;");
      await Bun.write(
        join(paths.optDir, "active", "console-api", "console-roles.sql"),
        "SELECT 1;",
      );
      const cfg = createDefaultConfig({ profile: "production", mode: "standalone" });
      const { secrets } = generateInitialSecrets();
      secrets.postgres_admin_password = "adm$$';DROP TABLE x;--secret";
      const allSecrets = Object.values(secrets).filter(
        (v): v is string => typeof v === "string" && v.length >= 8,
      );

      const recorded: Array<{
        cmd: string;
        args: readonly string[];
        env?: Record<string, string | undefined>;
      }> = [];
      const local = createLocalHostExecutor();
      const fakeHost: HostExecutor = {
        ...local,
        async exec(cmd, args, options) {
          recorded.push({ cmd, args, ...(options?.env ? { env: options.env } : {}) });
          if (cmd === "pg_dump") {
            const outIdx = args.indexOf("--file");
            if (outIdx >= 0 && args[outIdx + 1]) {
              await writeFile(args[outIdx + 1]!, "PGDMP-DATA");
            }
          }
          if (cmd === "psql" && args.some((a) => a.includes("pg_database"))) {
            return { exitCode: 0, stdout: "1\n", stderr: "" };
          }
          if (cmd === "psql" && args.some((a) => a.includes("schema_migrations"))) {
            return { exitCode: 0, stdout: "2026121010\n", stderr: "" };
          }
          return { exitCode: 0, stdout: "", stderr: "" };
        },
      };

      await ensureDatabasesExist(fakeHost, cfg, secrets);
      await applyDatabaseRolesAndLogins({ host: fakeHost, paths, config: cfg, secrets });
      await createDatabaseBackup({
        host: fakeHost,
        paths,
        config: cfg,
        secrets,
        reason: "prop-test",
      });

      expect(recorded.length).toBeGreaterThan(0);
      for (const call of recorded) {
        const joinedArgs = call.args.join(" ");
        for (const sec of allSecrets) {
          expect(joinedArgs, `secret leaked in ${call.cmd} argv`).not.toContain(sec);
        }
        if (call.cmd === "psql" || call.cmd === "pg_dump") {
          expect(call.env?.PGPASSWORD).toBe(secrets.postgres_admin_password);
        }
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("property I4: SSH, backupId, archive path, and Caddyfile containment reject all injections (seed 0x4004)", () => {
    const rng = makeRng(0x4004);
    const badHosts = [
      "",
      "-oProxyCommand=id",
      "-Jevil",
      "host name",
      "host;id",
      "host\nname",
      "host`id`",
      "user@host",
      "host/path",
    ];
    for (const h of badHosts) {
      expect(() => validateSshHost(h), h).toThrow();
    }
    for (let i = 0; i < 60; i++) {
      const ipv4 = `${rng.int(1, 254)}.${rng.int(0, 255)}.${rng.int(0, 255)}.${rng.int(1, 254)}`;
      expect(validateSshHost(ipv4)).toBe(ipv4);
      const fqdn = `node-${i}.prod-${rng.int(1, 9)}.example.com`;
      expect(validateSshHost(fqdn)).toBe(fqdn);
      const user = `ops_${i}`;
      expect(validateSshUser(user)).toBe(user);
      expect(parseSshTarget(`${user}@${fqdn}`).target).toBe(`${user}@${fqdn}`);
    }
    expect(validateSshHost("::1")).toBe("::1");
    expect(validateSshHost("2001:db8::1")).toBe("2001:db8::1");
    for (const badUser of ["", "-root", "root;id", "a b", "root\nid"]) {
      expect(() => validateSshUser(badUser), badUser).toThrow();
    }
    for (const badId of ["", "-oProxyCommand=id", "key\nfile", "key\x00file"]) {
      expect(() => validateSshIdentityFile(badId), badId).toThrow();
    }
    for (const badTarget of ["", "-oProxyCommand=id", "root@-host", "-user@host", "a@b@c"]) {
      expect(() => parseSshTarget(badTarget), badTarget).toThrow();
    }

    const badBackupIds = [
      "",
      "..",
      "../etc",
      "a/../b",
      "a/b",
      "a\\b",
      ".hidden",
      "-leading-dash",
      "id with space",
      "a..b",
      "x".repeat(129),
    ];
    for (const id of badBackupIds) {
      expect(() => validateBackupId(id), id).toThrow();
      expect(backupIdSchema.safeParse(id).success, id).toBe(false);
    }
    for (let i = 0; i < 50; i++) {
      const id = `backup_2026-12-${String(rng.int(1, 28)).padStart(2, "0")}.${i}`;
      expect(validateBackupId(id)).toBe(id);
      expect(backupIdSchema.safeParse(id).success).toBe(true);
    }

    const badArchivePaths = ["/etc/passwd", "../evil", "a/../../evil", "a\\b", "bad\x00name", ""];
    for (const p of badArchivePaths) {
      expect(() => assertSafeArchiveEntryPath(p, "/tmp/stg-extract-root"), p).toThrow();
    }

    const badDomains = [
      "evil.com { respond 200 }",
      "evil.com\nadmin.com",
      "http://evil.com",
      "evil.com/path",
      "evil;com",
      "-bad.example.com",
    ];
    for (const d of badDomains) {
      const cfg = createDefaultConfig({ profile: "production", mode: "standalone" });
      cfg.domain.api = d;
      expect(stgConfigSchema.safeParse(cfg).success, d).toBe(false);
    }

    const paths = resolveStgPaths();
    const { secrets } = generateInitialSecrets();
    for (let i = 0; i < 50; i++) {
      const mode = rng.pick(["standalone", "multi-node", "data-plane", "control-plane"] as const);
      const cfg = createDefaultConfig({
        profile: "production",
        mode,
        apiDomain: `api-${i}.example.com`,
        adminDomain: `admin-${i}.example.com`,
        clientDomain: `client-${i}.example.com`,
      });
      cfg.gateway.replicas = rng.int(1, 4);
      cfg.console.replicas = rng.int(1, 3);
      cfg.proxy.tls_mode = rng.pick(["auto", "http"] as const);
      const caddy = renderCaddyfile(cfg, paths);

      const openBraces = (caddy.match(/\{/g) ?? []).length;
      const closeBraces = (caddy.match(/\}/g) ?? []).length;
      expect(openBraces).toBe(closeBraces);

      const siteBlocks = caddy.split(/\n\n(?=(?:http:\/\/)?[a-z0-9.-]+ \{)/);
      const apiBlock = siteBlocks.find((b) => b.includes(`api-${i}.example.com`));
      const clientBlock = siteBlocks.find((b) => b.includes(`client-${i}.example.com`));
      const adminBlock = siteBlocks.find((b) => b.includes(`admin-${i}.example.com`));

      if (apiBlock) {
        expect(apiBlock).not.toContain("/internal");
        expect(apiBlock).not.toContain("/admin");
        expect(apiBlock).not.toContain("/metrics");
        expect(apiBlock).not.toContain(`:${cfg.gateway.internal_port}`);
        expect(apiBlock).not.toContain(`:${cfg.console.admin_port}`);
      }
      if (clientBlock) {
        expect(clientBlock).not.toContain("/internal");
        expect(clientBlock).not.toContain("/admin");
        expect(clientBlock).not.toContain("/metrics");
        expect(clientBlock).not.toContain(`:${cfg.gateway.internal_port}`);
        expect(clientBlock).not.toContain(`:${cfg.console.admin_port}`);
      }
      if (adminBlock) {
        expect(adminBlock).not.toContain(`:${cfg.gateway.internal_port}`);
        expect(adminBlock).toContain('handle /internal/* {\n\t\trespond "Not found" 404');
        expect(adminBlock).toContain('handle /metrics {\n\t\trespond "Not found" 404');
      }

      if (cfg.gateway.enabled) {
        for (const p of Object.values(publicInferencePaths)) {
          expect(caddy, `missing inference path ${p}`).toContain(p);
        }
        for (const prefix of geminiModelRoutePrefixes) {
          expect(caddy, `missing gemini prefix ${prefix}`).toContain(`${prefix}*`);
        }
        expect(caddy).toContain("method('OPTIONS')");
      }

      expect(validateConfigAndSecretsCompatibility(cfg, secrets)).toEqual([]);
    }
  });
});
