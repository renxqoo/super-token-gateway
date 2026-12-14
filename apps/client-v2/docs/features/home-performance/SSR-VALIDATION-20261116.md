# 公开页面 SSR 优化验收

日期：2026-11-16。实现分支为 `main`，开始验证时的工作区基线为 `1bbd5b86`，交付前包含独立提交的架构文档 `744f976d`。本轮只修改 client，未修改 CMS/Core 服务、HTTP/DTO、持久化、环境变量或首页视觉，未部署或向生产发送测试请求。

## 实现与不变量

- 首页正文与 Hero 在同一次 React 服务端渲染中共享 CMS envelope，分别校验内容。文本和 embedding 推荐已有封面时，不读取不会展示的详情示例。
- 默认 interface 的无取消读取统一使用无参数 React 缓存入口，消除 `()` 与 `(undefined)` 缓存键不一致产生的重复读取。Proxy 与 RSC 继续各自读取当前发布。
- 匿名 Core 报价按 origin 和完整模型 ID 合并在途请求，全局最多同时执行 20 个不同报价、保留 128 个键。调用总期限五秒，包含排队；共享传输最长十秒，最后订阅离开立即取消。完成、404、失败结果均移除，没有 TTL 或旧报价回退。
- 根布局仅传递 site/auth；公开路由组补充 catalog/cmsModel/home。详情、创作、定价、认证和控制台布局分别补充所需文案，保留试用登录弹窗复用的 console.keyPage。嵌套 Provider 继承父级文案，不在持久化根布局中按当前 URL 选择消息。
- 公共导出增加 `i18n/server.ts` 的 RouteMessages；新增详情、创作和定价布局。其他模块公共接口和上游契约保持原有定义。

## 回归与门禁

运行时为 Bun 1.4.4，Next.js 16.4.2。验证只使用本机回环服务和冻结 CMS/Core 装置。

| 检查 | 结果 |
| --- | --- |
| `bun run lint` | 通过，架构、类型感知检查和格式检查均无错误或警告 |
| `bun run typecheck` | 通过 |
| `bun run build` | macOS 本地构建与禁网 Linux amd64 构建均通过 |
| `bun run test` | 384 个文件、4527 个单测通过；开发和生产各 12 项浏览器冒烟通过 |
| 定向 `bun run test:e2e` | 公开页面、SSR、多语言、详情价格、定价与持久化布局导航 25 项，加 CMS 发布与故障恢复 22 项，全部通过 |
| Docker standalone | 标准 Dockerfile、Bun 1.4.4，首页、模型页、健康和静态资源访问验证通过 |
| 独立只读审查 | 已审查在途共享、取消、排队、资源释放和消息作用域；最终差异未发现确证缺陷 |
| `git diff --check` | 通过 |

总体覆盖率：statements **85.27%**（13148/15419）、branches **81.22%**（12106/14904）、functions **85.19%**（3482/4087）、lines **87.63%**（11671/13317）。`vitest.config.ts` 匹配范围内的门禁通过，不表示全仓每个文件均达到这些比例。新增在途报价模块的 lines/functions 为 100%、branches 为 92.3%；消息作用域和首页发布共享模块为 100%。

回归证据包括：修复前六项新用例因重复详情请求、整包消息和报价并发行为失败，修复后通过；登录弹窗消息依赖也取得先失败后通过的证据。真实生产模式 SSR 回归确认首页正文与 Hero 每请求只读一次 home，interface 从三次降为两次，第二个请求重新读取。SPA 回归通过 `performance.timeOrigin` 不变验证首页、控制台、充值和模型列表间的客户端导航。

定向入口：

```sh
bun run test:e2e e2e/home.spec.ts e2e/ssr.spec.ts e2e/locales.spec.ts e2e/pricing-page.spec.ts e2e/model-detail-price-presentation.spec.ts e2e/translation-navigation.spec.ts e2e/native-content.spec.ts --workers=2
```

扩大验证时，既有 `creation-center.spec.ts` 九项中八项通过，最后的旧用例失败：它查询图片 alt `output-a` 并期待图像的 Generation details/Reuse inputs。基线 HEAD 的 `media-history.tsx` 已使用 prompt_excerpt 作为 alt，且只为 audio 提供详情；现有单测也明确验证图像没有 Generation details。PNG 本身已在本机 Chromium 独立解码成功。该用例与既有 UI 不符，本轮没有修改实现、跳过或弱化它，也未将这次扩大验证报告为全通过。

## 本地 Docker 对照

标准 standalone + Bun 1.4.4、Linux amd64 在本机 Apple Silicon Docker 环境运行。client 限制为 1 CPU、1 GiB，冻结上游在独立容器的相同禁网网络命名空间中运行，没有端口发布和真实上游访问。

基线为已存在的 `oneaster-client:20261116-001`（`fdbb5670`），最终版本为本轮源码构建的 `oneaster-client:performance-final-20261116`。两者使用同一份 `fdbb5670` 冻结发布装置；之后的 Stripe 与文档提交不是本轮性能收益的归因对象。顺序为 baseline→optimized，再 optimized→baseline；每个页面先预热三秒，再以并发八请求测量十五秒。

每次读取完整 `response.text()`，检查关闭的 HTML、模型卡片和真实价格字段，另外采样响应头与正文。八组测量共 2525 个请求，HTTP 错误与正文降级均为零。早期仅 `arrayBuffer()` 计字节的测量不用于最终结论。

| 指标 | 基线 | 最终实现 |
| --- | ---: | ---: |
| 首页单页 HTML | 约 216.2 KB | 159.4 KB，减少约 26% |
| 模型列表单页 HTML | 188.4 KB | 131.6 KB，减少约 30% |
| 公开页翻译 JSON | 78294 B | 25680 B，减少约 67% |
| 首页单次 SSR 出站读取 | 17 | 14 |
| 模型列表单次 SSR 出站读取 | 29 | 28 |
| 并发负载下首页出站读取/请求 | 17 | 约 11.9 |
| 并发负载下模型列表出站读取/请求 | 29 | 约 20.6 |
| 首页两轮 RPS | 19.89 / 23.67 | 23.39 / 26.13 |
| 模型列表两轮 RPS | 16.07 / 18.64 | 19.62 / 17.83 |

首页两轮均值从 21.78 到 24.76 RPS，模型列表从 17.36 到 18.72 RPS；模型列表第二轮仍低于对应基线，因此不能断言列表吞吐已稳定提升。最终两轮的逐组吞吐、p95、cgroup CPU/内存、出站状态和完整响应采样保存在 `output/client-performance-20261116/comparison-final.json` 及同目录采样文件。两轮均值存在运行波动，不把本机模拟结果作为生产 1 CPU 实例的容量上限，也不能据此承诺 100 RPS。

本地消融确认默认列表超过八个报价时，八并发会引入额外等待；最终采用全局二十并发，保持默认二十卡的一波读取，同时限制多个页面叠加的调用量。没有启用整页缓存、Cache Components 或改变内容更新时效。后续如需跨请求保存已完成结果，需另行确定内容与报价的新鲜度要求。
