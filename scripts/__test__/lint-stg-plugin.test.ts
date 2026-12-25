import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

type OxlintDiagnostic = {
  readonly code?: string | undefined;
  readonly filename?: string | undefined;
  readonly message?: string | undefined;
};

const PLUGIN_PATH = resolve(import.meta.dir, "..", "lint-stg-plugin.mjs");
const OXLINT_BIN = resolve(import.meta.dir, "..", "..", "node_modules", ".bin", "oxlint");

function runOxlintOnFixtures(files: Readonly<Record<string, string>>): {
  readonly exitCode: number;
  readonly diagnostics: readonly OxlintDiagnostic[];
} {
  const root = mkdtempSync(join(tmpdir(), "stg-lint-plugin-"));
  try {
    const configPath = join(root, "oxlint.json");
    writeFileSync(
      configPath,
      JSON.stringify({
        jsPlugins: [PLUGIN_PATH],
        rules: {
          "stg/no-comments": "error",
          "stg/no-direct-security-headers": "error",
          "stg/no-cjk-locale-regex": "error",
          "stg/no-backend-cjk-literal": "error",
          "stg/no-duplicate-shared-helpers": "error",
          "stg/no-error-message-sniffing": "error",
        },
      }),
    );
    const targets: string[] = [];
    for (const [relPath, content] of Object.entries(files)) {
      const fullPath = join(root, relPath);
      mkdirSync(dirname(fullPath), { recursive: true });
      writeFileSync(fullPath, content);
      targets.push(fullPath);
    }
    const proc = Bun.spawnSync([OXLINT_BIN, "-c", configPath, "--format", "json", ...targets], {
      cwd: root,
      stdout: "pipe",
      stderr: "pipe",
    });
    const stdout = Buffer.from(proc.stdout).toString("utf8").trim();
    const parsed = stdout ? (JSON.parse(stdout) as { diagnostics?: OxlintDiagnostic[] }) : {};
    return { exitCode: proc.exitCode ?? -1, diagnostics: parsed.diagnostics ?? [] };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe("lint-stg-plugin rules under real oxlint", () => {
  test("rejects comments, obsolete Pragma, direct backend security headers, CJK regex/literals, duplicate helpers, and frontend message sniffing", () => {
    const res = runOxlintOnFixtures({
      "apps/console-api/src/bad.ts": [
        "// forbidden comment",
        "export function bad(headers: Headers, name: string) {",
        '  headers.set("pragma", "no-cache");',
        '  headers.set("x-frame-options", "DENY");',
        "  if (/[\\u4e00-\\u9fff]/.test(name)) return `${name} 的个人空间`;",
        '  if (new RegExp("\\\\p{Script=Han}", "u").test(name)) return name;',
        "  return name;",
        "}",
        "export function parseJsonField<T>(raw: T, fallback: T): T {",
        "  return raw ?? fallback;",
        "}",
        "export const backfillCardCeilings = <T,>(card: T): T => card;",
      ].join("\n"),
      "apps/front-admin/src/lib/bad-error.ts": [
        "export function check(body: { code?: string; message?: string }) {",
        '  const badHeaders = { pragma: "no-cache" };',
        '  if (body?.message?.toLowerCase().includes("current password")) return badHeaders.pragma;',
        '  if (/current password/i.test(body.message!)) return "bad2";',
        '  return body.code ?? "err";',
        "}",
      ].join("\n"),
      "packages/console-ui/src/lib/bad-sniff.ts": [
        "export function sniff(body: { message?: string }) {",
        '  return body.message?.startsWith("invalid") ?? false;',
        "}",
      ].join("\n"),
    });

    expect(res.exitCode).not.toBe(0);
    const codes = res.diagnostics.map((d) => d.code);
    expect(codes).toContain("stg(no-comments)");
    expect(codes).toContain("stg(no-direct-security-headers)");
    expect(codes).toContain("stg(no-cjk-locale-regex)");
    expect(codes).toContain("stg(no-backend-cjk-literal)");
    expect(codes).toContain("stg(no-duplicate-shared-helpers)");
    expect(codes).toContain("stg(no-error-message-sniffing)");
  });

  test("allows designated owners, triple-slash directives, clean frontend localization, and structured code checks", () => {
    const res = runOxlintOnFixtures({
      "packages/runtime/src/http-security.ts": [
        "export function apply(headers: Headers) {",
        '  headers.set("x-content-type-options", "nosniff");',
        '  headers.set("x-frame-options", "DENY");',
        "}",
      ].join("\n"),
      "packages/kernel/src/pricing/hydration.ts": [
        "export function parseJsonField<T>(raw: T, fallback: T): T {",
        "  return raw ?? fallback;",
        "}",
      ].join("\n"),
      "apps/front-admin/src/vite-env.d.ts": '/// <reference types="vite/client" />\n',
      "apps/front-admin/src/lib/good-error.ts": [
        "const map: Record<string, string> = {",
        '  current_password_required: "修改密码时必须填写当前密码",',
        "};",
        "export function check(body: { code?: string; message?: string }) {",
        '  return (body.code && map[body.code]) || body.message || "失败";',
        "}",
      ].join("\n"),
      "packages/console-ui/src/lib/good-ui.ts": [
        "export const labels = {",
        '  empty: "暂无数据",',
        "};",
      ].join("\n"),
      "apps/console-api/src/good.ts": [
        "export function defaultPersonalOrgName(displayName: string): string {",
        "  const trimmed = displayName.trim();",
        '  return trimmed.length > 0 ? trimmed.slice(0, 120) : "Personal";',
        "}",
      ].join("\n"),
    });

    expect(res.diagnostics).toEqual([]);
    expect(res.exitCode).toBe(0);
  });
});
