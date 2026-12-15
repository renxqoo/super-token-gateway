import type { ToolRuntime } from "@renxqoo/toolkit/core/runtime";
import type { ClusterStatusReport } from "../core/observe/status.ts";
import { promptConfirm, promptInput, promptSelect } from "./prompts.ts";
import { runInitWizard } from "./wizards.ts";

const MENU_ITEMS = [
  { key: "1", label: "1. 更新版本", action: "update" },
  { key: "2", label: "2. 配置管理", action: "config" },
  { key: "3", label: "3. 服务管理", action: "service" },
  { key: "4", label: "4. 查看日志", action: "logs" },
  { key: "5", label: "5. 版本回滚", action: "rollback" },
  { key: "6", label: "6. 数据库管理", action: "db" },
  { key: "7", label: "7. 备份与恢复", action: "backup" },
  { key: "8", label: "8. 系统诊断", action: "doctor" },
  { key: "9", label: "9. 资金检查", action: "billing" },
  { key: "0", label: "0. 退出", action: "exit" },
] as const;

const UNINITIALIZED_MENU_ITEMS = [
  { key: "1", label: "1. 初始化配置 (stg init)", action: "init" },
  { key: "2", label: "2. 系统诊断 (stg doctor)", action: "doctor" },
  { key: "0", label: "0. 退出", action: "exit" },
] as const;

export function padDisplayWidth(content: string, width: number): string {
  const currentWidth = Bun.stringWidth(content);
  if (currentWidth <= width) {
    return `${content}${" ".repeat(width - currentWidth)}`;
  }
  let out = "";
  let outWidth = 0;
  for (const ch of content) {
    const chWidth = Bun.stringWidth(ch);
    if (outWidth + chWidth > width - 1) break;
    out += ch;
    outWidth += chWidth;
  }
  return `${out}…${" ".repeat(Math.max(0, width - outWidth - 1))}`;
}

export function padBox(content: string, width = 57): string {
  return `│ ${padDisplayWidth(content, width)} │`;
}

const FIRST_INSTALL_MENU_ITEMS = [
  { key: "1", label: "1. 首次安装 (stg install)", action: "install" },
  { key: "2", label: "2. 配置管理", action: "config" },
  { key: "3", label: "3. 系统诊断 (stg doctor)", action: "doctor" },
  { key: "0", label: "0. 退出", action: "exit" },
] as const;

export function dashboardMenu(currentVersion: string | null | undefined) {
  if (currentVersion === undefined) return UNINITIALIZED_MENU_ITEMS;
  return currentVersion === null ? FIRST_INSTALL_MENU_ITEMS : MENU_ITEMS;
}

function renderDashboardFrame(status: ClusterStatusReport | null, cliVersion: string): string {
  const top = `┌${"─".repeat(59)}┐`;
  const mid = `├${"─".repeat(59)}┤`;
  const bot = `└${"─".repeat(59)}┘`;
  const envLabel = status?.environment ?? "Uninitialized";
  const header = `${padDisplayWidth(`Super Token Gateway (stg v${cliVersion})`, 42)}${envLabel.padStart(15)}`;

  const lines = [top, padBox(header), mid, padBox("")];
  if (!status) {
    lines.push(
      padBox("未检测到有效配置 (/etc/stg/config.yaml)"),
      padBox("请选择下方菜单初始化配置并完成首次安装"),
      padBox(""),
    );
  } else {
    const cur = `${status.currentVersion ?? "未安装"}${status.currentFlavor ? ` (${status.currentFlavor})` : ""}`;
    const lat = status.latestVersion ?? "-";
    lines.push(
      padBox(`当前版本  ${padDisplayWidth(cur, 20)} 最新版本  ${lat}`),
      padBox(`可用更新  ${String(status.updatesAvailable)}`),
      padBox(""),
      padBox("服务状态"),
      padBox(""),
    );
    for (const svc of status.services) {
      const dot =
        svc.status === "Running" || svc.status === "Leader" || svc.status === "Healthy" ? "●" : "○";
      const port = svc.port !== null ? String(svc.port).padEnd(6) : "      ";
      const ver = svc.version ?? "";
      lines.push(
        padBox(`  ${dot} ${padDisplayWidth(svc.name, 14)} ${svc.status.padEnd(11)} ${port} ${ver}`),
      );
    }
    const cons =
      status.metrics.conservationOk === true
        ? "正常"
        : status.metrics.conservationOk === false
          ? "异常"
          : "-";
    lines.push(
      padBox(""),
      padBox(
        `请求中  ${String(status.metrics.inFlight ?? "-").padEnd(10)} 错误率  ${status.metrics.errorRatePercent !== null ? `${status.metrics.errorRatePercent}%` : "-"}`,
      ),
      padBox(`未决预扣  ${String(status.metrics.pendingHolds ?? "-").padEnd(8)} 资金守恒  ${cons}`),
      padBox(""),
    );
  }
  lines.push(mid);
  const items = dashboardMenu(status?.currentVersion);
  for (const item of items) {
    lines.push(padBox(`  ${item.label}`));
  }
  lines.push(bot);
  return `${lines.join("\n")}\n`;
}

async function pauseReturn(): Promise<void> {
  await promptInput("\n按 Enter 返回主面板");
}

async function invokeAndPrint<T extends Record<string, unknown> = Record<string, unknown>>(
  runtime: ToolRuntime,
  tool: string,
  input?: Record<string, unknown>,
  options?: { dryRun?: boolean; confirmed?: boolean },
): Promise<{ ok: true; data: T } | { ok: false }> {
  const res = await runtime.invoke<T>({
    tool,
    ...(input ? { input } : {}),
    channel: "cli",
    ...(options?.dryRun !== undefined ? { dryRun: options.dryRun } : {}),
    ...(options?.confirmed !== undefined ? { confirmed: options.confirmed } : {}),
    onProgress({ id, state, progress }) {
      process.stderr.write(
        `  ${id} [${state}]${progress !== undefined ? ` (${progress}%)` : ""}\n`,
      );
    },
  });
  if (!res.ok) {
    process.stderr.write(`\n错误 [${res.error.subtype}]: ${res.error.message}\n`);
    if (res.error.hint) process.stderr.write(`提示: ${res.error.hint}\n`);
    return { ok: false };
  }
  process.stdout.write(`\n${JSON.stringify(res.data, null, 2)}\n`);
  return { ok: true, data: res.data };
}

function isUserCancellation(error: unknown): boolean {
  return error instanceof Error && error.message === "Cancelled by user";
}

export async function runTuiDashboard(params: {
  runtime: ToolRuntime;
  cliVersion: string;
}): Promise<number> {
  while (true) {
    process.stdout.write("\x1b[2J\x1b[H");
    const statusRes = await params.runtime.invoke<ClusterStatusReport>({
      tool: "status",
      input: { checkRemote: false },
      channel: "cli",
    });
    const status = statusRes.ok ? statusRes.data : null;
    process.stdout.write(renderDashboardFrame(status, params.cliVersion));

    const menuItems = dashboardMenu(status?.currentVersion);
    let choice: string;
    try {
      choice = await promptSelect(
        "选择操作",
        menuItems.map((item) => ({ label: item.label, value: item.action })),
      );
    } catch {
      return 0;
    }

    if (choice === "exit") return 0;

    try {
      if (choice === "init") {
        await runInitWizard(params.runtime);
        await pauseReturn();
      } else if (choice === "install") {
        const preview = await invokeAndPrint(params.runtime, "install", {}, { dryRun: true });
        if (preview.ok && (await promptConfirm("确认执行首次安装？", false))) {
          await invokeAndPrint(params.runtime, "install", {}, { confirmed: true });
        }
        await pauseReturn();
      } else if (choice === "update") {
        const checked = await invokeAndPrint<{
          components?: Array<{ changed?: boolean }>;
          databaseMigrations?: { total?: number; requiresStopWrite?: boolean };
        }>(params.runtime, "update.check");
        if (checked.ok) {
          const migrationsTotal = checked.data.databaseMigrations?.total ?? 0;
          const requiresStopWrite = Boolean(checked.data.databaseMigrations?.requiresStopWrite);
          const hasChanges =
            requiresStopWrite ||
            migrationsTotal > 0 ||
            (checked.data.components?.some((c) => Boolean(c.changed)) ?? true);
          if (!hasChanges) {
            process.stdout.write("\n当前已是最新版本，无需更新。\n");
          } else if (await promptConfirm("是否执行更新？", false)) {
            let allowSchemaMigration = false;
            if (migrationsTotal > 0) {
              const warning = requiresStopWrite
                ? `本次更新包含 ${migrationsTotal} 项数据库迁移且需要短暂停写窗口，确认继续？`
                : `本次更新包含 ${migrationsTotal} 项数据库迁移，确认继续？`;
              allowSchemaMigration = await promptConfirm(warning, false);
              if (!allowSchemaMigration) {
                process.stdout.write("已取消数据库迁移更新。\n");
              }
            }
            if (migrationsTotal === 0 || allowSchemaMigration) {
              await invokeAndPrint(
                params.runtime,
                "update",
                allowSchemaMigration ? { allowSchemaMigration: true } : {},
                { confirmed: true },
              );
            }
          }
        }
        await pauseReturn();
      } else if (choice === "config") {
        const action = await promptSelect("配置管理", [
          { label: "查看当前配置", value: "show" },
          { label: "校验配置", value: "validate" },
          { label: "查看未生效变更", value: "diff" },
          { label: "应用配置", value: "apply" },
          { label: "查看配置历史", value: "history" },
          { label: "回滚上一次配置", value: "rollback" },
          { label: "查看密钥指纹列表", value: "secrets" },
          { label: "返回", value: "back" },
        ]);
        if (action === "show") await invokeAndPrint(params.runtime, "config.show");
        else if (action === "validate") await invokeAndPrint(params.runtime, "config.validate");
        else if (action === "diff") await invokeAndPrint(params.runtime, "config.diff");
        else if (action === "apply") {
          const preview = await invokeAndPrint(
            params.runtime,
            "config.apply",
            {},
            { dryRun: true },
          );
          if (preview.ok && (await promptConfirm("确认应用配置？", false))) {
            await invokeAndPrint(params.runtime, "config.apply", {}, { confirmed: true });
          }
        } else if (action === "history") await invokeAndPrint(params.runtime, "config.history");
        else if (action === "rollback") {
          const preview = await invokeAndPrint(
            params.runtime,
            "config.rollback",
            {},
            { dryRun: true },
          );
          if (preview.ok && (await promptConfirm("确认回滚配置？", false))) {
            await invokeAndPrint(params.runtime, "config.rollback", {}, { confirmed: true });
          }
        } else if (action === "secrets") await invokeAndPrint(params.runtime, "secret.list");
        if (action !== "back") await pauseReturn();
      } else if (choice === "service") {
        const action = await promptSelect("服务管理", [
          { label: "启动全部服务", value: "start" },
          { label: "滚动重启全部服务", value: "restart" },
          { label: "停止全部服务", value: "stop" },
          { label: "返回", value: "back" },
        ]);
        if (action === "start") await invokeAndPrint(params.runtime, "start", { service: "all" });
        else if (action === "restart")
          await invokeAndPrint(params.runtime, "restart", { service: "all" });
        else if (action === "stop" && (await promptConfirm("确认停止所有服务？", false))) {
          await invokeAndPrint(params.runtime, "stop", { service: "all" }, { confirmed: true });
        }
        if (action !== "back") await pauseReturn();
      } else if (choice === "logs") {
        const svc = await promptSelect("选择日志服务", [
          { label: "全部", value: "all" },
          { label: "Gateway", value: "gateway" },
          { label: "Worker", value: "worker" },
          { label: "Console API", value: "console-api" },
          { label: "Caddy", value: "caddy" },
        ]);
        await invokeAndPrint(params.runtime, "logs", { service: svc, lines: 80 });
        await pauseReturn();
      } else if (choice === "rollback") {
        const preview = await invokeAndPrint(params.runtime, "rollback", {}, { dryRun: true });
        if (preview.ok && (await promptConfirm("确认回滚到上一版本？", false))) {
          await invokeAndPrint(params.runtime, "rollback", {}, { confirmed: true });
        }
        await pauseReturn();
      } else if (choice === "db") {
        const action = await promptSelect("数据库管理", [
          { label: "查看 Schema 状态", value: "status" },
          { label: "执行数据库迁移", value: "migrate" },
          { label: "刷新最小权限角色", value: "roles" },
          { label: "返回", value: "back" },
        ]);
        if (action === "status") await invokeAndPrint(params.runtime, "db.status");
        else if (action === "migrate" && (await promptConfirm("确认执行数据库迁移？", false))) {
          await invokeAndPrint(params.runtime, "db.migrate", {}, { confirmed: true });
        } else if (action === "roles" && (await promptConfirm("确认刷新数据库角色授权？", false))) {
          await invokeAndPrint(params.runtime, "db.roles", {}, { confirmed: true });
        }
        if (action !== "back") await pauseReturn();
      } else if (choice === "backup") {
        const action = await promptSelect("备份与恢复", [
          { label: "立即创建逻辑备份", value: "create" },
          { label: "查看备份列表", value: "list" },
          { label: "校验备份完整性", value: "verify" },
          { label: "从备份恢复数据库", value: "restore" },
          { label: "返回", value: "back" },
        ]);
        if (action === "create")
          await invokeAndPrint(params.runtime, "backup.create", { reason: "tui" });
        else if (action === "list") await invokeAndPrint(params.runtime, "backup.list");
        else if (action === "verify") {
          const id = await promptInput("输入备份 ID");
          if (id) await invokeAndPrint(params.runtime, "backup.verify", { backupId: id });
        } else if (action === "restore") {
          const id = await promptInput("输入要恢复的备份 ID");
          if (id) {
            const preview = await invokeAndPrint(
              params.runtime,
              "backup.restore",
              { backupId: id },
              { dryRun: true },
            );
            if (preview.ok && (await promptConfirm(`确认从备份 ${id} 恢复数据库？`, false))) {
              await invokeAndPrint(
                params.runtime,
                "backup.restore",
                { backupId: id },
                { confirmed: true },
              );
            }
          }
        }
        if (action !== "back") await pauseReturn();
      } else if (choice === "doctor") {
        await invokeAndPrint(params.runtime, "doctor");
        await pauseReturn();
      } else if (choice === "billing") {
        const action = await promptSelect("资金检查", [
          { label: "资金守恒校验", value: "check" },
          { label: "查看未决预扣", value: "holds" },
          { label: "查看待核账案例", value: "reconciliation" },
          { label: "财务汇总", value: "summary" },
          { label: "返回", value: "back" },
        ]);
        if (action === "check") await invokeAndPrint(params.runtime, "billing.check");
        else if (action === "holds") await invokeAndPrint(params.runtime, "billing.holds");
        else if (action === "reconciliation")
          await invokeAndPrint(params.runtime, "billing.reconciliation");
        else if (action === "summary") await invokeAndPrint(params.runtime, "billing.summary");
        if (action !== "back") await pauseReturn();
      }
    } catch (error) {
      if (isUserCancellation(error)) {
        continue;
      }
      throw error;
    }
  }
}
