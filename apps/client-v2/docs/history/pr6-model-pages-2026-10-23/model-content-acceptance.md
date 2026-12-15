# CMS 与客户端真实服务验收

> 历史记录：以下说明与结果属于原独立 PR #6，不代表当前整合版本。当前入口与证据边界见 [归档说明](README.md)。

> 本文为历史阶段验收，保留原始 684 条公开内容等测试前提。当前 702 条完整运营内容使用[发布验收](model-release-acceptance.md)中的脚本与标准。

`run-model-content-acceptance.mjs` 使用本仓库锁定的 Playwright、真实 Next.js 客户端、真实 Payload CMS 和 PostgreSQL。生产客户端使用仓库约定的 Bun 运行时，生产 CMS 使用 Node；脚本会核对 Bun 版本与客户端 `engines.bun` 一致。它不 mock CMS、不修改内容、不调用模型供应商、不充值或扣款。签名草稿预览仅使用两个本地 `.env` 中相同的随机预览密钥，报告不会输出密钥或有效 token。

## 准备

使用 `package.json` 指定的 Bun 与 Node 版本，分别冻结锁安装两个仓库依赖。CMS 数据库使用已完成迁移的本地 Docker PostgreSQL。真实 seed 必须成功，当前内容基线为 39 模型、18 语言：684 条可公开内容，18 条 Veo 草稿。

两个仓库均需完成生产构建。CMS 与客户端演示服务需分别运行在 `http://127.0.0.1:4192` 和 `http://127.0.0.1:4191`；客户端 `CMS_DEMO_MODE=true`，`CMS_URL` 指向该 CMS。两侧配置同一 `CMS_PREVIEW_SECRET`，客户端 `ONEASTER_APP_ORIGIN` 和 CMS `CMS_CLIENT_URL` 均指向客户端演示地址。

安装项目 Playwright 对应 Chromium，并把固定版本的 axe 放在独立工具目录，不修改应用依赖：

```sh
bun --bun node_modules/@playwright/test/cli.js install chromium
npm install --prefix /tmp/oneaster-axe-runtime --no-audit --no-fund @axe-core/playwright@4.14.0
```

从客户端仓库执行：

```sh
node docs/verification/run-model-content-acceptance.mjs \
  --axe-module=/tmp/oneaster-axe-runtime/node_modules/@axe-core/playwright \
  --output=output/model-content-acceptance
```

脚本会启动独立端口的生产 CMS 和生产客户端，后者使用 `CMS_DEMO_MODE=false`，连接真实 CMS 和同一个本地数据库；退出时只停止自己创建的子进程。运行期间不要重新构建这两个仓库，以免 `.next` 产物被替换。已有演示服务和 Docker 容器不会被停止。运行失败返回非零退出码。

默认 CMS 仓库在客户端的同级 `oneaster-cms`。Bun 不在 PATH 中时用 `--bun-executable=/absolute/path/to/bun` 指定锁定版本。可通过 `--client-root`、`--cms-root`、`--demo-origin`、`--cms-origin` 指定本地路径及服务地址。`--production-origin` 指定 canonical、hreflang 和 sitemap 所使用的 HTTPS 正式域名，默认为 `https://oneaster.com`；浏览器和 API 请求始终访问本机临时生产端口，不会访问该正式域名。OG 图片使用本机同路径验证。

已运行的演示服务默认标为 `production-demo`，适用于 `next start` 与 `CMS_DEMO_MODE=true`；若使用 `next dev`，请显式传入 `--demo-mode=development-demo`，避免把运行模式混写。`--demo-only` 或 `--production-only` 可用于定位失败；任何单独模式结果都不能替代完整验收。脚本要求 shell 有 localhost、Chromium 和本地数据库运行所需权限。

## 检查范围

- 对照 CMS 的 18 份源 JSON，检查每种语言公开记录数、正文及每个参数默认值的类型和值；确认私有审核字段不进入公开 DTO。
- 实际加载 18 种语言的 Seedance 页面，核对 HTML `lang`、阿拉伯文 `dir=rtl`、正文和界面翻译、canonical、18 语言 hreflang、JSON-LD FAQ 与可见源内容，以及 OG 图片的 HTTP 状态和图片数据。
- 每种语言保存桌面全页截图，英文、中文、日文和阿拉伯文另存 390px 手机截图，检查横向溢出和未捕获浏览器错误。演示和正式配置的生产模式分别执行。
- 通过真实 CMS 草稿和真实客户端 Cookie 检查匿名不可见、过期/篡改/重复 token、有效预览、跨语言和跨模型隔离、noindex、退出预览后再次不可见。
- 通过真实 HTTP 和浏览器表单检查 mock 参数错误及成功结果，确认 `mode=mock`、`generated=false`；生产端点返回 `mock_disabled`，页面没有执行按钮。
- 检查缺失内容和不支持的语言返回 404；演示配置禁止索引并返回空 sitemap；生产 sitemap 为 684 个已发布语言页面加 3 个站点入口，排除草稿。
- 英文、中文、阿拉伯文桌面及手机视口执行 axe WCAG 2.2 AA 自动检查，保存完整结果和 incomplete 项。`review-scrollable-contrast.mjs` 仅复核已证明来自合法横滚容器裁切的对比度待定项：每个节点实际聚焦并滚入视口，检查完整可见、无遮挡和整页无溢出，再对同一节点重跑同一对比度规则；未知原因或复测未通过则失败。原始待定记录不删除，也不跳过任何规则。自动检查通过不代表辅助技术人工测试和所有 WCAG 要求均已覆盖。
- 在真实生产服务上测量同一组 6 个视口的 LCP、CLS、TTFB、DOMContentLoaded、load 和传输字节；每次使用新的浏览器上下文。LCP ≤ 2500ms、CLS ≤ 0.1 作为本地实验室验收线。数据来自无 CPU/网络节流的本机环境，手机项仅改变视口，不是物理手机或线上真实用户性能，也不生成 Lighthouse 分数。

## 产物和判断

`acceptance-results.json` 包含逐项结果、失败原因和测量值；PNG 为截图，`*-axe-*.json` 为 axe 原始报告，`production-performance-*.json` 为性能证据，生产 sitemap/robots 与子进程日志另存。

任何失败都应按真实原因修复并重跑对应检查，最终再完成全量验收。脚本不会降低断言、自动跳过失败或修正 CMS 数据。源内容正在编辑、数据库尚未重 seed、构建过期或开发服务正在 HMR 时产生的失败，应在状态稳定后重新验证，不能作为通过证据。
