# 原 PR #6 模型页验收历史

本目录保存 2026-10-23 原独立 PR #6 模型内容页的验收说明、执行脚本与紧凑结果。它们针对当时的 `/{slug}`、`/{locale}/{slug}`、`/api/model-pages`、`/api/cms-preview` 和 v1 预览 token，并非当前整合版本的验收入口。

这些脚本仅作为历史源代码保留，当前版本不要执行。文档中的“当前流程”、固定十八语言、模型/报价数量、通过结果和运行命令均属于原 PR #6 的历史环境，不能作为单一路由、v2 补充草稿预览、真实 Core 调用或当前发布通过的证据。

四份 `release-evidence/*.json` 保持原始内容，含原执行时的文件路径、命令与结果；没有为适配新目录或当前架构改写证据。原图、音视频或编辑素材的来源资料仍在原素材目录，不在此处重复存储。

当前公开入口为 `/{locale}/models/{slug}`，已发布主体 DTO 携带补充 `documentation`；完整站点目前启用 en、zh。当前实现见 [CMS 模型资料接入](../../architecture/cms-model-pages.md)，当前真实浏览器入口见 [真实服务验收](../../verification/real-service-e2e.md)。新入口不会调用本目录脚本，也不读取这些 JSON 结果。

| 历史产物 | 当时覆盖范围 |
| --- | --- |
| `model-content-acceptance.md`、`run-model-content-acceptance.mjs`、`model-content-audit-checks.mjs` | 独立公开内容、旧预览入口、固定语言、mock 参数、早期可访问性与本地性能 |
| `model-structure-acceptance.md`、`run-model-structure-acceptance.mjs` | 原独立详情的信息结构、变体、表单及示例 |
| `model-release-acceptance.md`、`run-model-release-acceptance.mjs`、`run-model-preview-release-acceptance.mjs` | 当时发布库与 v1 草稿隔离 |
| `review-release-accessibility.mjs`、`review-scrollable-contrast.mjs`、`review-solid-text-contrast.mjs` | 上述旧验收的可访问性复核辅助代码 |
| `release-evidence/` | 原 PR #6 的浏览器、预览、门禁和可访问性紧凑报告 |
