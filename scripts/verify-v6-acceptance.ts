import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

type StepCheck = {
  readonly id: string;
  readonly label: string;
  readonly command: readonly string[];
  readonly cwd?: string;
};

type StepResult = {
  readonly id: string;
  readonly label: string;
  readonly passed: boolean;
  readonly exitCode: number;
  readonly durationMs: number;
  readonly summary: string;
};

const ROOT = resolve(import.meta.dir, "..");

const CHECKS: readonly StepCheck[] = [
  { id: "check", label: "TypeScript typecheck", command: ["bun", "run", "check"] },
  { id: "lint", label: "Oxlint strict lint", command: ["bun", "run", "lint"] },
  { id: "fmt", label: "Format check", command: ["bun", "run", "fmt:check"] },
  { id: "openapi", label: "OpenAPI contract sync", command: ["bun", "run", "openapi:check"] },
  { id: "unit", label: "Root unit & architecture suite", command: ["bun", "run", "test"] },
  {
    id: "compatibility",
    label: "D1-D5 Agent & ecosystem compatibility matrix",
    command: ["bun", "run", "test:compatibility"],
  },
  {
    id: "integration",
    label: "B1-B7 & G1-G6 real PG+Redis integration & golden vectors (V1-V8)",
    command: ["bun", "run", "test:integration"],
  },
  {
    id: "front_admin",
    label: "Admin frontend typecheck/lint/test/build",
    command: ["sh", "-lc", "bun run typecheck && bun run lint && bun run test && bun run build"],
    cwd: resolve(ROOT, "apps/front-admin"),
  },
  {
    id: "front_client",
    label: "Client frontend typecheck/lint/test/build",
    command: ["sh", "-lc", "bun run typecheck && bun run lint && bun run test && bun run build"],
    cwd: resolve(ROOT, "apps/front-client"),
  },
  { id: "build", label: "Production bundle build", command: ["bun", "run", "build"] },
  { id: "artifact", label: "Production artifact smoke", command: ["bun", "run", "test:artifact"] },
  {
    id: "durability",
    label: "B6 SIGKILL crash recovery & conservation",
    command: ["bun", "run", "test:durability"],
  },
];

function extractSummary(stdout: string, stderr: string): string {
  const combined = `${stdout}\n${stderr}`
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  return combined.slice(-5).join(" | ").slice(0, 400);
}

async function runCommand(step: StepCheck): Promise<{ result: StepResult; stdout: string }> {
  const started = performance.now();
  const proc = Bun.spawn([...step.command], {
    cwd: step.cwd ?? ROOT,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  const durationMs = Math.round(performance.now() - started);
  const summary = extractSummary(stdout, stderr);
  const passed = exitCode === 0;
  console.log(`[${passed ? "PASS" : "FAIL"}] ${step.id} (${durationMs}ms) — ${step.label}`);
  if (!passed) {
    console.error(summary);
  }
  return {
    stdout,
    result: {
      id: step.id,
      label: step.label,
      passed,
      exitCode,
      durationMs,
      summary,
    },
  };
}

async function main() {
  const includeBench = process.argv.includes("--with-bench");
  const reportArgIndex = process.argv.indexOf("--out");
  const reportPath =
    reportArgIndex >= 0 && process.argv[reportArgIndex + 1]
      ? resolve(ROOT, process.argv[reportArgIndex + 1]!)
      : resolve(ROOT, "docs/performance/v6-acceptance-report.json");

  const steps: StepCheck[] = includeBench
    ? [
        ...CHECKS,
        {
          id: "bench_c1_c6",
          label: "C1-C6 full-durability performance & WAL benchmark",
          command: ["bun", "run", "bench:prod"],
        },
      ]
    : [...CHECKS];

  const results: StepResult[] = [];
  let benchDetails: unknown = null;
  for (const step of steps) {
    const outcome = await runCommand(step);
    results.push(outcome.result);
    if (step.id === "bench_c1_c6") {
      try {
        benchDetails = JSON.parse(outcome.stdout);
      } catch {
        benchDetails = null;
      }
    }
  }

  const locProc = Bun.spawn(["bun", "scripts/count-loc.ts"], {
    cwd: ROOT,
    stdout: "pipe",
    stderr: "pipe",
  });
  const locText = await new Response(locProc.stdout).text();
  await locProc.exited;
  const totalMatch = /GRAND TOTAL\s+\d+\s+(\d+)/.exec(locText);
  const totalNonTestLoc = totalMatch ? Number(totalMatch[1]) : null;
  const locWithinBudget = totalNonTestLoc !== null && totalNonTestLoc <= 165_000;

  const allPassed = results.every((r) => r.passed) && locWithinBudget;
  const report = {
    generated_at: new Date().toISOString(),
    branch: "v6",
    all_passed: allPassed,
    loc_budget_max: 165_000,
    total_non_test_loc: totalNonTestLoc,
    loc_within_budget: locWithinBudget,
    steps: results,
    ...(benchDetails !== null ? { bench_details: benchDetails } : {}),
  };

  await mkdir(dirname(reportPath), { recursive: true });
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  console.log(`Acceptance report written to ${reportPath}`);
  console.log(`ALL_PASSED=${allPassed} TOTAL_NON_TEST_LOC=${totalNonTestLoc}`);
  process.exit(allPassed ? 0 : 1);
}

await main();
