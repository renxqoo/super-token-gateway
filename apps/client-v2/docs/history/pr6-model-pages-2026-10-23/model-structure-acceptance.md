# 真实模型页结构验收

> 历史记录：以下说明与结果属于原独立 PR #6，不代表当前整合版本。当前入口与证据边界见 [归档说明](README.md)。

> 本文为历史阶段验收，保留原始 684 条公开内容等测试前提。当前 702 条完整运营内容使用[发布验收](model-release-acceptance.md)中的脚本与标准。

运行文件建议保存在客户端 `docs/verification/run-model-structure-acceptance.mjs`。它使用项目锁定的 Playwright、已运行的真实 production 客户端和 Payload CMS，读取相邻 CMS 仓库的数据 JSON 作为内容基线。不会模拟 CMS，不修改数据库，不重启任何服务，不读取或输出密钥。

## 准备与运行

两个仓库均已安装依赖、完成迁移及完整 seed，客户端已构建并启动；运行期间不要重建或改 seed。客户端默认地址为 `http://127.0.0.1:4191`，CMS 为 `http://127.0.0.1:4192`，客户端须为 `CMS_DEMO_MODE=true` 的生产预览。本脚本验证当前公开内容结构，生产禁 mock、草稿授权、SEO/sitemap 等沿用独立的完整集成验收脚本。

安装对应项目版本的 Playwright Chromium，并在独立工具目录安装固定 `@axe-core/playwright@4.14.0`。从客户端工作目录执行：

```sh
node docs/verification/run-model-structure-acceptance.mjs \
  --axe-module=/tmp/oneaster-axe-runtime/node_modules/@axe-core/playwright \
  --output=output/model-structure-acceptance
```

参数：`--client-root` 默认当前工作目录；`--cms-root` 默认客户端相邻的 `oneaster-cms`；`--origin` 与 `--cms-origin` 指定本机服务；`--output` 默认 `output/model-structure-acceptance`；`--axe-module` 默认按客户端 node_modules 解析。脚本限定服务 host 为 localhost/127.0.0.1/::1；最后一项会向本机 `/api/model-playground/mock` 提交输入，并确认 `mode=mock`、`generated=false`。它不访问竞品，也不向外部站点提交表单。

## 检查与证据

共 35 组检查：4 类模型 × 桌面/手机的章节锚点、粘性导航遮挡、浏览器前进/后退、参数表、单变体说明、重复能力内容、接入状态和示例加载；GPT-5.6 三变体联动；18 语言手机方向、翻译、表格横滚及页面宽度；英文/中文/阿语桌面及手机 axe WCAG 2.2 AA（含 incomplete 项）；本地 mock 的错误与成功流程；独立 Chromium context 仅向本机 origin 授予 clipboard 权限，验证中文 Kling Motion 页整页复制保留实际枚举字段及明确的非最终 API 契约边界。

锚点检查等待实际 smooth scroll 进入目标视口，不在点击瞬间断言动画中间位置。参数横滚要求表格自身保留宽度、页面宽度不超视口，不接受 body `overflow-x:hidden` 掩盖内容。默认参数表检查真实 CMS 的公开字段（CMS 将空 options 标准化为 []）；未绕过任何内容约束。

结果为 `structure-acceptance.json`，含构建 ID、逐项结果和失败原因。axe 保存完整原始 JSON，失败或 incomplete 不会自动忽略。共享的 `review-scrollable-contrast.mjs` 只接受合法横滚裁切导致的 `elmPartiallyObscured`：逐节点聚焦、滚入视口、检查完整可见且无遮挡，然后重跑同一节点的对比度规则。任何未知待定项或复测失败都会阻止通过，原始报告仍然保留。截图包括各模型全页/首屏及变体、参数、示例、API 接入区的单独截图；重点多语截图覆盖 en/zh/ja/ar。新结构验收不能替代已发布模型的真实供应商调用、辅助技术人工测试或生产访问量下的性能测试。

非零退出码表示有失败。滚动、横向溢出或数据尚未 seed 完成的结果应按根因修复，不得通过删除断言或给所有页面隐藏 overflow 来消除失败。红→绿证据应分别归档，不覆盖首次缺陷报告；这次移动端 body 782px→390px 的红证据留在 `output/structure-audit-20261023/acceptance/red-initial-build` 和相邻 `red-mobile-overflow-cause.json`/PNG 中。
