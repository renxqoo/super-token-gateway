# 模型目录发布验收

> 历史记录：以下说明与结果属于原独立 PR #6，不代表当前整合版本。当前入口与证据边界见 [归档说明](README.md)。

本轮覆盖 39 个模型 × 18 语、47 个变体、完整 API 文档与运营包。先执行仓库 `lint`、`typecheck`、`build`、`test`，再对真实生产构建和 Docker PostgreSQL 运行以下检查。历史 content/structure 脚本保留阶段证据，当前验收以本流程为准。

## 完整公开内容

使用 Bun 1.4.3，CMS 使用 Node 24 启动生产构建。为本轮测试创建名称含 `_release_test_` 的独立数据库，执行全部迁移，并通过 `--atomic-models --update-managed --publish-reviewed` 导入 `oneaster-cms/releases/2026-10-23.1/content`。第一次应为 702 inserted，重复应为 702 unchanged。

准备三个本地生产服务：客户端开启 mock、CMS 指向测试数据库、另一个客户端关闭 mock。关闭 mock 的生产配置仍须有有效 HTTPS canonical origin。安装本仓库 Playwright 对应 Chromium，固定 `@axe-core/playwright@4.14.0` 可放在外部工具目录，不变更应用依赖。

```sh
node docs/verification/run-model-release-acceptance.mjs \
  --origin=http://127.0.0.1:4193 \
  --cms-origin=http://127.0.0.1:4194 \
  --disabled-origin=http://127.0.0.1:4195 \
  --axe-module=/tmp/oneaster-axe-runtime/node_modules/@axe-core/playwright \
  --output=output/model-release-acceptance
```

检查真实 CMS 返回的 702 条记录、4,158 个报价行、私有字段隔离、39 份 Schema、47 个变体请求、非法请求、全部素材及音视频 Range。18 语分别验证桌面与 390px 手机、方向、标题、章节、参数表、语言链接、Schema 下载、实际表单提交和 axe。五类代表模型的可见 cURL、Python、JavaScript 代码实际执行；响应必须为 mock 且 generated=false。关闭 mock 的服务仍展示页面和 Schema，POST 必须拒绝。

axe 的 violations 不能忽略。对 incomplete 记录保留原始结果：横向滚动内容先滚入视口再检查；仅在精确节点复测无法分类时，验证真实字形位置、遮挡命中、裁切、纯色背景合成和至少 4.5:1 对比度。渐变、滤镜、透明度和遮挡等无法证明的情况仍失败。无音轨视频以 ffprobe 独立证明，并核对与审核后完整场景及镜头描述精确匹配的文本替代。复核工具有低对比度、遮挡、裁切等负控，不能用“无 violations”替代 incomplete 审查。

## 草稿预览隔离

完整公开内容检查后，在同一个专用测试库中运行 CMS 的 `scripts/model-pages/prepare-preview-fixture.ts`。该脚本仅允许名称含 `_release_test_` 的数据库，将测试库中的 Veo 18 条替换为草稿，用于验证匿名拒绝。不要对日常预览或生产数据库运行。

```sh
node docs/verification/run-model-preview-release-acceptance.mjs \
  --origin=http://127.0.0.1:4193 \
  --cms-origin=http://127.0.0.1:4194 \
  --output=output/model-release-preview
```

客户端 `.env` 中的预览密钥必须与测试 CMS 匹配。测试覆盖匿名页面/API 拒绝、有效签名、过期/篡改/重复参数拒绝、语言与模型作用域、HttpOnly/SameSite cookie、预览 noindex 与 canonical 隔离、退出后重新拒绝。报告不包含密钥或有效 token。

## 交付边界

公开页面、编辑素材、价格与文档可随匹配的 CMS/client 版本发布。尚未连接供应商的执行返回明确 mock；素材不冒充目标模型输出，价格是用户确认的冻结运营配置。此验收不声称完成真实模型调用、支付、供应商性能/SLA 或所有语言的母语认证。

最终通过数量、构建信息和两轮对抗审查见 CMS 仓库 `docs/model-pages/release/final-acceptance-20261023.md`；完整运营包的 `manifest.json` 记录每个可分发文件的 SHA-256。`output/` 原始截图和日志不入 Git，紧凑结果与可重跑脚本保留在仓库。
