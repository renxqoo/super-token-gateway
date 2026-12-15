import {
  createStgRuntime,
  insertFlagBeforeDoubleDash,
  normalizeStgArgv,
  parseLogsFollowOptions,
  resolveToolForArgv,
  STG_CLI_VERSION,
} from "./runtime.ts";
import { runTuiDashboard } from "./tui/dashboard.ts";
import { promptConfirm } from "./tui/prompts.ts";
import {
  runConfigEditInteractive,
  runInitWizard,
  runLogsFollowInteractive,
  runSecretSetInteractive,
} from "./tui/wizards.ts";

function hasFlagBeforeDoubleDash(argv: readonly string[], names: readonly string[]): boolean {
  for (const token of argv) {
    if (token === "--") break;
    if (names.some((name) => token === name || token.startsWith(`${name}=`))) return true;
  }
  return false;
}

async function main(): Promise<void> {
  const rawArgv = process.argv.slice(2);
  const isInteractiveTty = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const stg = createStgRuntime({ version: STG_CLI_VERSION });

  try {
    if (rawArgv.length === 0 && isInteractiveTty) {
      process.exitCode = await runTuiDashboard({
        runtime: stg.runtime,
        cliVersion: STG_CLI_VERSION,
      });
      return;
    }

    const argv = normalizeStgArgv(rawArgv);

    if (
      argv[0] === "logs" &&
      hasFlagBeforeDoubleDash(argv, ["--follow", "-f"]) &&
      !hasFlagBeforeDoubleDash(argv, ["--help", "-h", "--json"])
    ) {
      const parsed = parseLogsFollowOptions(argv);
      if (!parsed.ok) {
        process.stderr.write(`${parsed.error}\n`);
        process.exitCode = 2;
        return;
      }
      process.exitCode = await runLogsFollowInteractive(stg.paths, parsed);
      return;
    }

    if (
      isInteractiveTty &&
      !hasFlagBeforeDoubleDash(argv, [
        "--json",
        "--help",
        "-h",
        "--dry-run",
        "--input",
        "--input-file",
      ])
    ) {
      if (argv.length === 1 && argv[0] === "init") {
        process.exitCode = await runInitWizard(stg.runtime);
        return;
      }
      if ((argv[0] === "config" && argv[1] === "edit") || argv[0] === "config.edit") {
        process.exitCode = await runConfigEditInteractive(stg.runtime, stg.deps.host, stg.paths);
        return;
      }
      if (
        ((argv[0] === "secret" && argv[1] === "set") || argv[0] === "secret.set") &&
        !hasFlagBeforeDoubleDash(argv, ["--value", "--value-file"])
      ) {
        const keyArg = argv[0] === "secret.set" ? argv[1] : argv[2];
        const safeKey = keyArg && !keyArg.startsWith("-") ? keyArg : undefined;
        process.exitCode = await runSecretSetInteractive(stg.runtime, safeKey);
        return;
      }

      const matchedTool = resolveToolForArgv(argv, stg.runtime.listLocalOfflineTools());
      if (
        matchedTool &&
        matchedTool.policy.mode === "write" &&
        matchedTool.policy.confirmation === "required" &&
        !hasFlagBeforeDoubleDash(argv, ["-y", "--yes"])
      ) {
        if (matchedTool.policy.dryRun) {
          const previewCode = await stg.cli.execute(insertFlagBeforeDoubleDash(argv, "--dry-run"));
          if (previewCode !== 0) {
            process.exitCode = previewCode;
            return;
          }
        }
        const ok = await promptConfirm("\n确认执行以上变更？", false);
        if (!ok) {
          process.stdout.write("已取消。\n");
          process.exitCode = 0;
          return;
        }
        process.exitCode = await stg.cli.run(insertFlagBeforeDoubleDash(argv, "--yes"));
        return;
      }
    }

    process.exitCode = await stg.cli.run(argv);
  } finally {
    stg.close();
  }
}

await main();
