# Buildkite

CI 使用 [.buildkite/pipeline.yml](pipeline.yml)，在 `linux-medium` 托管队列执行。队列要求 Linux amd64、本机 Docker、Buildx 和 mise，至少可为验证容器分配 3 CPU、4 GiB 内存；当前队列提供 4 vCPU、16 GB 内存。Bun 通过 mise 安装为 `package.json` 指定的 1.4.5。

## 平台设置

在 Buildkite 的 `renxqoo` 组织创建 `oneaster-client` Pipeline，关联 `juyuanzhisuan/oneaster-client` 私有仓库，默认分支为 `main`。GitHub App 仅授予该仓库访问权。启用 `main` 提交与 PR 构建、GitHub 状态回写，以及过期 PR 构建取消。

Pipeline 初始步骤：

```yaml
steps:
  - label: Load pipeline
    agents:
      queue: linux-medium
    command: buildkite-agent pipeline upload .buildkite/pipeline.yml
```

仓库文件须先进入待构建提交，随后才使用上述上传入口。首次连接时可将 `pipeline.yml` 的完整内容直接填入平台步骤编辑器，验证当前远端提交；该次构建不包含本地未提交改动。

GitHub App 安装需要组织允许相应操作；仓库管理员权限不代表拥有组织安装权限。安装尚未完成时，私有仓库检出与 App 事件触发均未接通。

## 验证与产物

发布入口在 Linux 容器内执行 lint、typecheck、build、单测覆盖率、开发和生产冒烟及最终镜像验证。随后在 Agent 执行剩余浏览器回归，使用 `ONEASTER_E2E_EXCLUDE_SMOKE=1` 排除已运行的 `pilot:` 冒烟。全部成功后才上传两个精确路径的发布文件，并写入构建元数据 `release-id`、`release-commit`。

版本号为 `bk-<build-id>-<retry-count>`，同一作业重试使用新版本。失败日志与浏览器 trace 通过 `artifact_paths` 保存；校验失败的发布包不作为可部署产物上传。容器内失败 trace 由现有发布入口导出到 `output/release-failure/`。

生产 origin 固定为 `https://oneaster.ai` 和 `http://127.0.0.1:9091`，必须与服务器配置一致。CI 不读取生产环境文件或 SSH 私钥。保留现有 GitHub Actions，直到 Buildkite 实际成功并完成 GitHub 必需检查迁移。

## 部署已验证产物

从成功构建的 `verified-release` 步骤下载该次 `release-id` 对应的 Docker 包和 `.sha256` 文件；跨 Pipeline 下载须指定源 build ID，不按最新构建猜测。下载后按 [生产部署](../deploy/README.md) 校验、上传、安装、验收和回滚，不重新构建。

自动生产部署须在受保护的部署环境配置独立 SSH 凭据及主机公钥固定校验，只接受可信主分支的成功构建。部署队列串行执行，部署前确认目标提交仍为允许发布的主分支版本，避免旧构建覆盖新版本。生产安装后仍须按仓库部署技能清理本项目旧产物、保留当前版与回滚版并复验。
