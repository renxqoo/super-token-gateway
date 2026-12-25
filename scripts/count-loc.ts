import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { extname, join } from "node:path";

export type WorkspaceLocCount = {
  readonly workspace: string;
  readonly files: number;
  readonly lines: number;
};

export type LocReport = {
  readonly workspaces: readonly WorkspaceLocCount[];
  readonly db_plus_billing: { readonly files: number; readonly lines: number };
  readonly payments: { readonly files: number; readonly lines: number };
  readonly native: { readonly files: number; readonly lines: number };
  readonly grand_total: { readonly files: number; readonly lines: number };
};

const SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".sql", ".rs"]);
const EXCLUDED_DIRS = new Set(["__test__", "node_modules", "dist", "target", ".turbo", "coverage"]);
const TEST_FILE_RE = /\.(?:test|spec)\.[a-z0-9]+$/i;

function countLines(text: string): number {
  if (text.length === 0) return 0;
  let lines = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) lines++;
  }
  if (text.charCodeAt(text.length - 1) !== 10) lines++;
  return lines;
}

async function walkDirectory(dir: string, acc: { files: number; lines: number }): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (EXCLUDED_DIRS.has(entry.name)) continue;
      await walkDirectory(fullPath, acc);
    } else if (entry.isFile()) {
      if (!SOURCE_EXTENSIONS.has(extname(entry.name).toLowerCase())) continue;
      if (TEST_FILE_RE.test(entry.name)) continue;
      const text = await Bun.file(fullPath).text();
      acc.files += 1;
      acc.lines += countLines(text);
    }
  }
}

export async function collectLocReport(rootDir = process.cwd()): Promise<LocReport> {
  const workspaces: WorkspaceLocCount[] = [];

  for (const group of ["apps", "packages", "native"] as const) {
    const groupPath = join(rootDir, group);
    if (!existsSync(groupPath)) continue;
    const entries = await readdir(groupPath, { withFileTypes: true });
    const sorted = entries
      .filter((entry) => !entry.name.startsWith(".") && !EXCLUDED_DIRS.has(entry.name))
      .sort((a, b) => a.name.localeCompare(b.name));

    let rootFiles = 0;
    let rootLines = 0;
    for (const entry of sorted) {
      const fullPath = join(groupPath, entry.name);
      if (entry.isDirectory()) {
        const acc = { files: 0, lines: 0 };
        await walkDirectory(fullPath, acc);
        workspaces.push({
          workspace: `${group}/${entry.name}`,
          files: acc.files,
          lines: acc.lines,
        });
      } else if (
        entry.isFile() &&
        SOURCE_EXTENSIONS.has(extname(entry.name).toLowerCase()) &&
        !TEST_FILE_RE.test(entry.name)
      ) {
        const text = await Bun.file(fullPath).text();
        rootFiles += 1;
        rootLines += countLines(text);
      }
    }
    if (rootFiles > 0) {
      workspaces.push({ workspace: group, files: rootFiles, lines: rootLines });
    }
  }

  const byName = new Map(workspaces.map((item) => [item.workspace, item]));
  const db = byName.get("packages/db") ?? { files: 0, lines: 0 };
  const billing = byName.get("packages/billing") ?? { files: 0, lines: 0 };
  const payments = byName.get("packages/payments") ?? { files: 0, lines: 0 };
  const nativeTotals = workspaces
    .filter((item) => item.workspace === "native" || item.workspace.startsWith("native/"))
    .reduce((sum, item) => ({ files: sum.files + item.files, lines: sum.lines + item.lines }), {
      files: 0,
      lines: 0,
    });
  const grandTotal = workspaces.reduce(
    (sum, item) => ({ files: sum.files + item.files, lines: sum.lines + item.lines }),
    { files: 0, lines: 0 },
  );

  return {
    workspaces,
    db_plus_billing: { files: db.files + billing.files, lines: db.lines + billing.lines },
    payments: { files: payments.files, lines: payments.lines },
    native: nativeTotals,
    grand_total: grandTotal,
  };
}

function formatTable(report: LocReport): string {
  const nameWidth = Math.max(
    "Workspace".length,
    "packages/db + packages/billing".length,
    ...report.workspaces.map((item) => item.workspace.length),
  );
  const pad = (label: string, files: number, lines: number) =>
    `${label.padEnd(nameWidth)}  ${String(files).padStart(6)}  ${String(lines).padStart(9)}`;
  const divider = "-".repeat(nameWidth + 19);
  const rows = [
    `${"Workspace".padEnd(nameWidth)}   Files      Lines`,
    divider,
    ...report.workspaces.map((item) => pad(item.workspace, item.files, item.lines)),
    divider,
    pad(
      "packages/db + packages/billing",
      report.db_plus_billing.files,
      report.db_plus_billing.lines,
    ),
    pad("packages/payments", report.payments.files, report.payments.lines),
    pad("native", report.native.files, report.native.lines),
    divider,
    pad("GRAND TOTAL", report.grand_total.files, report.grand_total.lines),
  ];
  return rows.join("\n");
}

if (import.meta.main) {
  const asJson = process.argv.includes("--json");
  const report = await collectLocReport(process.cwd());
  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatTable(report));
  }
}
