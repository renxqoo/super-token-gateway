# 生产部署

生产使用 Docker Compose host network + 主机 Caddy。应用监听 `127.0.0.1:9090`，CMS 使用 `http://127.0.0.1:9091`，公网域名为 `oneaster.ai`。

## 构建与产物

CI 和本机使用同一入口：

```sh
bun install --frozen-lockfile
ONEASTER_SITE_ORIGIN=https://oneaster.ai \
ONEASTER_CONTENT_ORIGIN=http://127.0.0.1:9091 \
bun run deploy:release -- <release-id>
```

入口在 Linux amd64 容器内执行 lint、typecheck、生产构建、单测覆盖率和开发及生产浏览器冒烟。生产应用构建一次，浏览器测试使用独立 `.next/e2e` 构建，分组复用测试包。工具链由包配置、固定下载摘要和镜像提供，不在各层比较精确版本。

唯一发布产物：

- `output/oneaster-client-<release-id>.docker.tar.gz`
- `output/oneaster-client-<release-id>.docker.tar.gz.sha256`

包内只有 `image.tar`、`release.json` 和 `deploy/`。Next.js 的 standalone 目录只用于组装镜像，不作为备用发布包。最终镜像在隔离 CMS/新网关 下验证容器健康、匿名路由、静态资源和缺配置启动行为。

CI 使用生产 origin 调用该入口，补充执行未被冒烟覆盖的浏览器回归，成功后保存同一 Docker 包。下载 CI 成品即可部署，不再次本地构建。尚无 CI 成品的代码可在本机出包；本机需要 Bun、Git、curl 和支持 Linux amd64 的 Docker 引擎。

Buildkite 配置、队列要求、源码连接及产物下载约束见 [Buildkite](../.buildkite/README.md)。

## 上传与安装

服务器需要 glibc Linux amd64、Docker Engine、Docker Compose v2、systemd、curl 和 Bun。服务器仅校验、加载镜像、启动和回滚。

```sh
scp output/oneaster-client-<release-id>.docker.tar.gz* root@server:/var/tmp/
ssh root@server
cd /var/tmp
sha256sum -c oneaster-client-<release-id>.docker.tar.gz.sha256
mkdir oneaster-client-<release-id>
tar -xzf oneaster-client-<release-id>.docker.tar.gz -C oneaster-client-<release-id>
cd oneaster-client-<release-id>
/usr/local/bin/bun deploy/docker.ts init
sudoedit /etc/oneaster-client/docker.env
/usr/local/bin/bun deploy/docker.ts install
```

首次安装使用 [production.env.example](production.env.example) 配置环境；后续安装不覆盖该文件。`ONEASTER_SITE_ORIGIN` 和 `ONEASTER_CONTENT_ORIGIN` 必须与构建值一致；修改这些地址需要重新出包。

配置接受唯一的 `KEY=value`：监听固定为 `NODE_ENV=production`、`HOSTNAME=127.0.0.1`、`PORT=9090`。`ONEASTER_APP_ORIGIN` 使用正式 HTTPS 域名，`ONEASTER_SITE_ORIGIN` 与它一致。新网关 base URL、会话密钥和客户端 IP 头由服务端配置提供；base URL 可含 `/gateway-test`，不填写 `/v1`，不使用旧登录代理或 Core 服务令牌。`ONEASTER_RUNTIME` 只接受 `bun` 或 `node`，默认 `bun`。

## Caddy 与健康

```text
浏览器 HTTPS → 主机 Caddy :443 → 127.0.0.1:9090 client 容器
                               → 127.0.0.1:9091 CMS
                               → 新网关 API
```

[compose.host.yaml](compose.host.yaml) 是唯一 Compose 模板，使用 host network 连接同机上游。Caddy 参考配置见 [caddy-client.example](caddy-client.example)：保留正式 Host、注入可信客户端 IP、清理浏览器伪造的服务令牌。共享 Caddy 配置由主机维护，安装脚本不覆盖它。

安装使用 `/run/oneaster-client-deploy.lock.flock` 互斥锁。发布目录为 `/opt/oneaster-client/docker/releases/<release-id>`，已有版本不可覆盖。新容器必须匹配已验证镜像身份，并通过容器、回环 HTTP 和 SNI HTTPS 健康检查；失败恢复上一个版本及巡检状态。

`/health/live` 必须返回 200 和 `live=true`。`/health/ready` 检查 CMS；CMS 降级时允许 503 和 `ready=false`，正常应为 200 和 `ready=true`。60 秒巡检仅重启连续 liveness 失败的容器，5 分钟冷却，部署锁被占用时跳过。

## 状态与回滚

```sh
/usr/local/bin/bun /opt/oneaster-client/docker/current/deploy/docker.ts status
/usr/local/bin/bun /opt/oneaster-client/docker/current/deploy/docker.ts check
/usr/local/bin/bun /opt/oneaster-client/docker/current/deploy/docker.ts rollback
```

回滚使用已保存的旧 Docker 包、镜像身份和相同健康门禁，不重新构建。既有发布目录与 `compose.host.yaml` 契约保持一致。
