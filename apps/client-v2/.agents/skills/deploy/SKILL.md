---
name: deploy
description: OneAster client 的生产发布、更新、回滚、健康巡检与发布后产物清理。用户要求发布、部署、上线、更新服务器、回滚，排查 oneaster.ai 或 47.236.107.192，或清理本项目旧版本、镜像、发布临时包时使用；仅处理 client 的 Docker Compose + 主机 Caddy 部署，不用于其他应用或本地开发服务。
---

# Deploy

OneAster client 只使用 Docker Compose host network + 主机 Caddy。CI 与本机共用 `deploy:release`，只生成 Docker 离线包及摘要；服务器负责产物校验、部署锁、加载镜像、启动、健康检查和失败回滚。完整流程见 `deploy/README.md`，边界和测试迁移见 `docs/architecture/deployment.md`。

## 不变式（先读这个）

这些是流程的地基，违反任何一个都会造成部署失败或线上事故：

1. **构建期固化 origin**：`next.config.ts` 把 `ONEASTER_SITE_ORIGIN` 和 `ONEASTER_CONTENT_ORIGIN` 烧进产物（`ONEASTER_BUILT_CONTENT_ORIGIN`）。发布命令传什么，服务器 `docker.env` 就必须是什么，运行时 instrumentation 校验不一致直接退出进程。改域名或 CMS 地址 = 必须重新出包，不能只改服务器配置。
2. **端口固定**：client 9090、CMS 9091、Core 内部入口 8081。`deploy/lib/config.ts` 强制 `PORT=9090` 且 CMS origin 必须回环 HTTP。
3. **老应用共存**：服务器上老版本（`/opt/oneaster`、容器 `oneaster-app-1`、4173）保留不删。我们独占 `/opt/oneaster-client`、`/etc/oneaster-client`、compose 项目 `oneaster-client`。不做任何针对老应用的操作。
4. **发布产物不可覆盖**：版本号已存在（本地 output 或服务器 releases 目录）时发布/安装直接拒绝，换新版本号重试，不覆盖。
5. **readiness 降级语义**：CMS 不可用时 `/health/ready` 503 + `{"ready":false}` 是降级状态，安装门禁放行；liveness 永远必须是 200。当前生产 CMS 已部署，正常验收应为 ready 200 + `{"ready":true}`。

## 环境事实

| 项         | 值                                                                                                                             |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------ |
| 服务器     | `root@47.236.107.192`（glibc Linux x86_64，Alibaba Cloud Linux 4）                                                             |
| 服务器 Bun | `/usr/local/bin/bun`；安装、状态、巡检和回滚沿用已部署工具，不以宿主补丁版本作为门禁                                           |
| 本地要求   | Bun（按 `package.json`）、Git、curl、本地 Docker；当前验证容器需可分配至少 3 CPU、4 GiB 内存，目标平台为 linux/amd64           |
| 公网入口   | `https://www.oneaster.ai` 与 `https://oneaster.ai` 同一内容；CF 把 www 301 到主域（无害）                                      |
| edge       | systemd `oneaster-edge.service`（Caddy，配置 `/etc/oneaster/Caddyfile`，证书在 `/var/lib/oneaster-edge/data/caddy/...`）       |
| 运行时切换 | `ONEASTER_RUNTIME=bun\|node`，默认 bun；镜像工具链版本以 `Dockerfile`、`package.json`、`scripts/lib/release-toolchain.ts` 为准 |
| 生产配置   | `/etc/oneaster-client/docker.env`（0600 root；本地参考 `.env.prod`）                                                           |

## 发布流程

### 1. 本地检查与出包

先确认待发布的源码、工作区改动和服务器当前/上一版本，再找同一源码的成功 CI 产物。存在本次要发布的未提交改动时，不能仅凭 HEAD 相同复用 CI 包。取得合格成品后不再次本地构建；没有可用 CI 成品时，使用下列同一入口在 Linux 容器内完成 lint/typecheck/build/test 与最终镜像隔离验证。CI 还会执行未被冒烟覆盖的浏览器回归，通过后才上传同一 Docker 包。

本地构建前检查 Docker 可分配资源：`docker info --format '{{.NCPU}} CPUs; {{.MemTotal}} bytes'`。当前 `scripts/release-local.ts` 固定使用 `--cpus=3`、`--memory=4g`；如果 CI 报 `range of CPUs ... only 2 CPUs available`，失败发生在创建验证容器时，应用门禁尚未执行。可在资源充足的本机运行同一发布入口，不跳过检查或使用旧产物代替。若未额外执行 CI 剩余浏览器回归，交付时单独说明。

工具链由包配置、固定下载摘要和镜像提供，不反复比较 Node/Bun 精确版本。Next standalone 仅为镜像内部输入，不生成备用包。

```sh
bun install --frozen-lockfile
ONEASTER_SITE_ORIGIN=https://oneaster.ai \
ONEASTER_CONTENT_ORIGIN=http://127.0.0.1:9091 \
bun run deploy:release -- <release-id>   # 例 20261027-003
```

出包前只读取服务器配置中需要核对的非秘密字段，不输出完整 `docker.env`。两项构建 origin 必须与服务器配置逐字符一致：当前 `ONEASTER_SITE_ORIGIN=https://oneaster.ai`、`ONEASTER_CONTENT_ORIGIN=http://127.0.0.1:9091`。不要将 site origin 写成 www 域名。

产物在 `output/`：`oneaster-client-<id>.docker.tar.gz`（+ `.sha256`）。首次下载工具链后使用 `output/.toolchain-cache` 缓存。唯一成品为 Docker 包及其摘要，不使用主机部署或其他代理模板。

### 2. 上传与安装

```sh
scp output/oneaster-client-<id>.docker.tar.gz output/oneaster-client-<id>.docker.tar.gz.sha256 root@47.236.107.192:/var/tmp/
ssh root@47.236.107.192
cd /var/tmp && sha256sum -c oneaster-client-<id>.docker.tar.gz.sha256
mkdir oneaster-client-<id>
tar -xzf oneaster-client-<id>.docker.tar.gz -C oneaster-client-<id>   # xattr 警告忽略
cd oneaster-client-<id> && /usr/local/bin/bun deploy/docker.ts install
```

安装自动完成：校验包与镜像身份 → `docker load` → compose up → 容器、本机 + SNI HTTPS 健康门禁 → 切 current/previous 链接 → 启用巡检。状态、巡检和回滚不以宿主 Bun 补丁版本作为门禁。`docker.env` 支持 `ONEASTER_RUNTIME=bun|node`，以及可为空的 `ONEASTER_CORE_SERVICE_TOKEN`。成功输出 `Docker install completed`。

普通上传优先使用上面的两文件 SCP。若单连接持续缓慢，可将压缩包按 4 MiB 分片，用最多 8 个并发 SSH/SCP 连接上传到唯一临时目录，按编号拼接，再用原始 `.sha256` 校验完整包后安装。切换方式时只终止本次上传进程、处理本次未完成副本，不覆盖正式 release。将本地分片、远端分片与拼接目录纳入第 4 步清理。

### 3. 验收

```sh
/usr/local/bin/bun /opt/oneaster-client/docker/current/deploy/docker.ts status
/usr/local/bin/bun /opt/oneaster-client/docker/current/deploy/docker.ts check
```

公网抽查（本地执行）：`https://oneaster.ai/`（跟随 307 到 `/en`，200，标题使用 CMS 发布的 SEO 内容）、`/models` `/docs` `/login` 200、`/health/live` `{"live":true}`、`/health/ready` 200 + `{"ready":true}`。CMS 不可用时 ready 503 表示上游降级，需要核对 CMS 状态。

### 4. 成功发布后的清理（必须执行）

每次本项目发布通过第 3 步验收后，必须清理已无用途的过程产物和更旧版本，再交付发布结果。当前 `deploy/docker.ts install` 不执行此清理，执行者须完成以下收尾。只读巡检不触发删除；发布失败或恢复未完成时，保留排障和回滚必需产物。

1. **先保护当前版与回滚版**：读取 `/opt/oneaster-client/docker/current`、`previous` 的实际目标，只保留这两份正式发布目录和对应镜像。删除前校验保留目录的 `release.json`、`image.tar` 摘要、部署文件及镜像身份，保证上一成功版本可按现有入口回滚。首次部署允许没有 `previous`；已有链接异常或保留包校验失败时停止清理并报告。
2. **复用部署锁**：通过 `deploy/lib/deploy-lock.ts` 的锁实现或等价内核 `flock`，持有 `/run/oneaster-client-deploy.lock.flock` 完成清单核对与删除，避免与安装、回滚、巡检重启并发。锁被占用时不清理；在锁内重新核对 `current`、`previous` 和候选对象身份，发生变化时重新盘点。
3. **明确归属与删除清单**：只删除当前项目的具体路径和镜像标签。正式目录限 `/opt/oneaster-client/docker/releases/` 中未保留的 client 发布目录；临时包需结合本次传输记录、发布元数据、实际路径和引用关系确认属于 client，不能仅凭文件名前缀删除。跳过仍被进程、容器、挂载或其他应用引用的对象，不沿符号链接清理到范围外。
4. **清除服务器冗余副本**：正式发布包完整性已确认后，删除本项目在 `/tmp`、`/var/tmp` 留下的上传压缩包、摘要伴随文件、解压副本、传输分片及中间目录，包括当前版和回滚版的临时重复副本；两份正式发布目录中的 `image.tar`、`release.json`、`deploy/`、`image.env` 必须保留。
5. **仅删除旧 client 镜像**：仓库名必须精确为 `oneaster-client`，排除保留版本及被任何运行中或已停止容器引用的镜像，核对标签对应的镜像 ID 后使用 `docker image rm --no-prune <tag>`。禁止强制删除、主机级 `prune`，或删除其他应用的容器、镜像、卷、网络和配置；共享镜像层由 Docker 引用关系保护。
6. **清理本地过程垃圾**：仅清理由本次发布生成、归属明确且已无用途的临时构建/打包目录、传输分片和验证容器/镜像。保留当前版和回滚版所需成品、发布日志、验收记录、失败 trace 及 `output/.toolchain-cache`；禁止整体清空 `output/` 或清理其他任务的产物。
7. **清理后复验并报告**：按容器 ID 对比清理前后全部容器的镜像 ID、运行状态、启动时间与重启次数，以及其他应用镜像引用和受保护配置的校验值。集合按键归一化，不把整个 `docker inspect` JSON 或持续更新的健康检查记录当作不变值；快照有差异时先只读复核并定位具体字段，不忽略真实状态变化。复验第 3 步的 `status`、`check`、公网页面与 live/ready，并确认巡检 timer 仍启用。报告保留版本、实际删除数量、释放空间及未处理项和原因；清理失败须明确报告，不能因清理失败自动回滚或重启已验收的服务。

### 5. 回滚

```sh
/usr/local/bin/bun /opt/oneaster-client/docker/current/deploy/docker.ts rollback
```

切回上一成功版本并重新走健康门禁。保留的发布目录位于 `/opt/oneaster-client/docker/releases/`，更旧版本在成功发布后按第 4 步清理。

## 已知坑位（遇到先对号入座）

- **install 报 `Docker recovery unit state cannot be safely restored`**：先看巡检 service 是否正在运行；瞬时状态可能使安装保护性中止。待 service 空闲后核对发布目录，再有界重试；同一错误持续出现时先只读排查，不反复删除目录或修改巡检配置。
- **install 报 `EEXIST ... mkdir releases/<id>`**：先分辨已安装版本和失败遗留目录。不得覆盖 current/previous；失败遗留目录须在部署锁内确认未被引用后，才按明确路径清理并重试，否则使用新 release ID。
- **install 报 `An unmanaged oneaster-client Docker project already exists`**：先核对容器标签、镜像、端口和托管链接，不用 `docker rm -f` 绕过校验；确认归属与故障状态后，只处理本项目残留。
- **容器启动即退出，日志 `ONEASTER_SITE_ORIGIN must match the build configuration`**：出包与运行时 origin 不一致。核对构建值和服务器配置，选择纠正本次误配或按新 origin 重新出包，不能只改服务器配置强行启动。
- **Caddy 改动**：只改 `/etc/oneaster/Caddyfile`（不是 `/opt/oneaster/` 下那份）；证书路径用 `/var/lib/oneaster-edge/data/caddy/...`（`/data/...` 字面路径 reload 会报找不到）；`systemctl reload oneaster-edge` 原子失败保旧配置。改前先 `cp` 备份。
- **公网与源站结果不一致**：用 `curl --resolve oneaster.ai:443:47.236.107.192 https://oneaster.ai/en` 绕过 CF，对比状态、Location 和页面内容再定位。www 301 到主域是现有预期，不能仅因出现 301 就删除边缘规则或修改共享 Caddy。

## CMS 与 Core 依赖

- **Core**：`127.0.0.1:8081`（`ONEASTER_API_ORIGIN`）。沿用 client 的生产认证配置，不读取其他应用的秘密来完成普通发布。认证配置缺失时 client 不退出，登录页仍可渲染并记录 `Invalid OneAster authentication configuration`；登录页 200 不能证明认证功能可用。
- **CMS（new-cms）**：已部署，监听 `127.0.0.1:9091`。client 出包时已固化该地址，正常 readiness 为 200；503 时检查 CMS 服务及公开 interface。

## 发布后必查清单

1. `deploy/docker.ts status` 显示 running; healthy; release=<新版本>
2. 公网主域 `/` 200、`/health/live` 200
3. 巡检 `systemctl is-enabled oneaster-client-docker-watch.timer` = enabled
4. 老应用容器 `oneaster-app-1` 仍在运行（未受影响）
5. 按第 4 步完成本项目产物清理，当前版与上一可回滚版完整保留，清理后复验通过并记录释放空间
