import { copyFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ToolRuntime } from "@renxqoo/toolkit/core/runtime";
import {
  configFilePath,
  loadConfig,
  saveConfig,
  validateConfigObject,
} from "../core/config/manager.ts";
import { loadSecrets, validateConfigAndSecretsCompatibility } from "../core/config/secrets.ts";
import { parseYaml } from "../core/config/yaml.ts";
import type { HostExecutor } from "../core/host/executor.ts";
import { unitsForConfig, type ServiceTarget } from "../core/services/systemd.ts";
import type { StgPaths } from "../core/state/store.ts";
import {
  promptConfirm,
  promptInput,
  promptMultiSelect,
  promptPassword,
  promptSelect,
} from "./prompts.ts";

export function splitEditorCommand(raw: string): string[] {
  const args: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else if (ch === "\\" && quote === '"' && i + 1 < raw.length) {
        current += raw[++i]!;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current.length > 0) {
        args.push(current);
        current = "";
      }
    } else {
      current += ch;
    }
  }
  if (current.length > 0) args.push(current);
  return args.length > 0 ? args : ["vi"];
}

export async function runInitWizard(runtime: ToolRuntime): Promise<number> {
  process.stdout.write("\n欢迎使用 Super Token Gateway\n\n");
  const mode = await promptSelect("选择部署模式", [
    { label: "单机部署", value: "standalone", hint: "Gateway + Worker + Console + 前端" },
    { label: "多节点部署", value: "multi-node", hint: "共享外置 PostgreSQL 与 Redis" },
    { label: "仅安装数据面", value: "data-plane", hint: "Gateway + Worker" },
    { label: "仅安装管理端", value: "control-plane", hint: "Console API + 管理后台 + 用户门户" },
  ]);

  const profile = await promptSelect("选择运行配置档位", [
    {
      label: "生产模式 (production)",
      value: "production",
      hint: "强制独立 Worker、Redis、最小权限角色",
    },
    { label: "评估模式 (evaluation)", value: "evaluation", hint: "允许关闭 Redis 用于单机评估" },
  ]);

  const flavor = await promptSelect("选择发布风味", [
    { label: "AOT 原生版 (推荐，默认)", value: "aot", hint: "体积小 60%、冷启动快、低内存" },
    { label: "Standard 非 AOT 兜底版", value: "standard", hint: "标准 JIT 独立编译" },
  ]);

  const selectedComponents = await promptMultiSelect(
    "确认组件列表",
    [
      { label: "Gateway", value: "gateway" },
      { label: "Worker", value: "worker" },
      { label: "Console API", value: "console-api" },
      { label: "管理后台", value: "front-admin" },
      { label: "用户门户", value: "front-client" },
    ],
    mode === "data-plane"
      ? ["gateway", "worker"]
      : mode === "control-plane"
        ? ["console-api", "front-admin", "front-client"]
        : ["gateway", "worker", "console-api", "front-admin", "front-client"],
  );

  const postgresMode = await promptSelect("数据库 (PostgreSQL 17)", [
    { label: "使用已有 PostgreSQL", value: "external" },
    { label: "安装本地 PostgreSQL", value: "local" },
  ]);

  let postgresHost: string | undefined;
  let postgresPort: number | undefined;
  if (postgresMode === "external") {
    postgresHost = await promptInput("PostgreSQL 主机地址", "127.0.0.1");
    const rawPort = await promptInput("PostgreSQL 端口", "5432");
    const parsedPort = Number(rawPort);
    if (Number.isInteger(parsedPort) && parsedPort >= 1 && parsedPort <= 65535) {
      postgresPort = parsedPort;
    }
  }

  const redisMode = await promptSelect(
    "Redis",
    profile === "production"
      ? [
          { label: "使用已有 Redis", value: "external" },
          { label: "安装本地 Redis", value: "local" },
          { label: "Redis Sentinel 高可用", value: "sentinel" },
        ]
      : [
          { label: "使用已有 Redis", value: "external" },
          { label: "安装本地 Redis", value: "local" },
          { label: "暂不启用 (仅评估模式)", value: "disabled" },
        ],
  );

  let redisSentinelUrls: string[] | undefined;
  let redisSentinelMaster: string | undefined;
  if (redisMode === "sentinel") {
    const rawUrls = await promptInput(
      "Redis Sentinel 地址列表 (逗号分隔，生产至少 3 个)",
      "redis://10.0.0.11:26379,redis://10.0.0.12:26379,redis://10.0.0.13:26379",
    );
    redisSentinelUrls = rawUrls
      .split(",")
      .map((u) => u.trim())
      .filter(Boolean);
    redisSentinelMaster = await promptInput("Redis Sentinel Master 名称", "mymaster");
  }

  const hasGateway = selectedComponents.includes("gateway");
  const hasAdmin = selectedComponents.includes("front-admin");
  const hasClient = selectedComponents.includes("front-client");
  const hasConsole = selectedComponents.includes("console-api");
  const gatewayInternalUrl =
    !hasGateway && (hasConsole || selectedComponents.includes("worker"))
      ? await promptInput("远程 Gateway 内网地址（含协议和端口）")
      : undefined;
  const apiDomain =
    hasGateway || hasConsole ? await promptInput("API 域名", "api.example.com") : undefined;
  const adminDomain = hasAdmin ? await promptInput("管理后台域名", "admin.example.com") : undefined;
  const clientDomain = hasClient
    ? await promptInput("用户门户域名", "console.example.com")
    : undefined;
  const bootstrapAdminEmail = await promptInput("首次引导管理员邮箱 (可选，留空跳过)", "");

  const res = await runtime.invoke({
    tool: "init",
    channel: "cli",
    input: {
      profile,
      mode,
      flavor,
      postgresMode,
      ...(postgresHost ? { postgresHost } : {}),
      ...(postgresPort ? { postgresPort } : {}),
      redisMode,
      ...(redisSentinelUrls && redisSentinelUrls.length > 0 ? { redisSentinelUrls } : {}),
      ...(redisSentinelMaster ? { redisSentinelMaster } : {}),
      ...(apiDomain ? { apiDomain } : {}),
      ...(gatewayInternalUrl ? { gatewayInternalUrl } : {}),
      ...(adminDomain ? { adminDomain } : {}),
      ...(clientDomain ? { clientDomain } : {}),
      ...(selectedComponents.length > 0 ? { components: selectedComponents } : {}),
      ...(bootstrapAdminEmail ? { bootstrapAdminEmail } : {}),
    },
  });
  if (!res.ok) {
    process.stderr.write(`初始化失败: ${res.error.message}\n`);
    return 1;
  }
  process.stdout.write(`\n初始化完成:\n${JSON.stringify(res.data, null, 2)}\n`);
  if (mode !== "standalone")
    process.stdout.write("\n加入已有集群前，请先同步集群密钥和数据库登录配置。\n");
  process.stdout.write("\n运行 `stg install` 完成首次上线。\n");
  return 0;
}

export async function runConfigEditInteractive(
  runtime: ToolRuntime,
  host: HostExecutor,
  paths: StgPaths,
): Promise<number> {
  const srcPath = configFilePath(paths.etcDir);
  const editorCmd = splitEditorCommand(process.env.VISUAL || process.env.EDITOR || "vi");
  const tempDir = await mkdtemp(join(tmpdir(), "stg-config-edit-"));
  const draftPath = join(tempDir, "config.yaml");
  try {
    await copyFile(srcPath, draftPath);
    const proc = Bun.spawn([...editorCmd, draftPath], {
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
    });
    const code = await proc.exited;
    if (code !== 0) return code;
    const edited = await readFile(draftPath, "utf8");
    const original = await readFile(srcPath, "utf8");
    if (edited === original) {
      process.stdout.write("配置未变更。\n");
      return 0;
    }

    let parsedRaw: unknown;
    try {
      parsedRaw = parseYaml(edited);
    } catch (error) {
      process.stderr.write(
        `YAML 解析失败，未修改原配置文件: ${error instanceof Error ? error.message : String(error)}\n`,
      );
      return 2;
    }
    const validation = validateConfigObject(parsedRaw);
    if (!validation.valid || !validation.config) {
      process.stderr.write(
        `配置校验失败，未修改原配置文件:\n${validation.issues.map((i) => `  - ${i.path}: ${i.message}`).join("\n")}\n`,
      );
      return 2;
    }
    try {
      const secrets = await loadSecrets(paths.etcDir);
      const compatIssues = validateConfigAndSecretsCompatibility(validation.config, secrets);
      if (compatIssues.length > 0) {
        process.stderr.write(
          `配置与密钥兼容性校验失败，未修改原配置文件:\n${compatIssues.map((i) => `  - ${i.path}: ${i.message}`).join("\n")}\n`,
        );
        return 2;
      }
    } catch {
      void 0;
    }

    await saveConfig(host, paths.etcDir, validation.config);

    const diffRes = await runtime.invoke({ tool: "config.diff", channel: "cli" });
    if (diffRes.ok) {
      process.stdout.write(`\n变更预览:\n${JSON.stringify(diffRes.data, null, 2)}\n`);
    }
    if (await promptConfirm("是否立即应用配置？", true)) {
      const applyRes = await runtime.invoke({
        tool: "config.apply",
        channel: "cli",
        confirmed: true,
      });
      if (!applyRes.ok) {
        process.stderr.write(`应用失败: ${applyRes.error.message}\n`);
        return 1;
      }
      process.stdout.write("配置已成功应用。\n");
    }
    return 0;
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

export async function runSecretSetInteractive(runtime: ToolRuntime, key?: string): Promise<number> {
  const chosenKey = key ?? (await promptInput("输入要设置的密钥名称"));
  if (!chosenKey) return 2;
  const secretValue = await promptPassword(`输入 ${chosenKey} 的新值 (不回显)`);
  if (!secretValue) return 2;
  const confirm = await promptConfirm(`确认更新密钥 ${chosenKey}？`, false);
  if (!confirm) return 0;
  const res = await runtime.invoke({
    tool: "secret.set",
    channel: "cli",
    input: { key: chosenKey, value: secretValue },
    confirmed: true,
  });
  if (!res.ok) {
    process.stderr.write(`设置失败: ${res.error.message}\n`);
    if (res.error.hint) process.stderr.write(`提示: ${res.error.hint}\n`);
    return 1;
  }
  process.stdout.write(`${JSON.stringify(res.data, null, 2)}\n`);
  return 0;
}

export async function runLogsFollowInteractive(
  paths: StgPaths,
  options: {
    service?: ServiceTarget;
    lines?: number;
    since?: string;
    level?: string;
  } = {},
): Promise<number> {
  const config = await loadConfig(paths.etcDir);
  const service = options.service ?? "all";
  const units = unitsForConfig(config, service);
  if (units.length === 0) {
    process.stderr.write(`服务 '${service}' 未在当前配置中启用。\n`);
    return 1;
  }
  const args = [
    "-f",
    "-n",
    String(options.lines ?? 100),
    ...(options.since ? ["--since", options.since] : []),
    ...(options.level ? ["-p", options.level] : []),
    ...units.flatMap((u) => ["-u", u]),
  ];
  const proc = Bun.spawn(["journalctl", ...args], {
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  });
  return proc.exited;
}
