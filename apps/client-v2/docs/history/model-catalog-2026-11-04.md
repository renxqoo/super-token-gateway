# 模型目录媒体与性能核验（2026-11-04）

本次在已整合的 CMS 模型目录上优先加载首张封面。PublishedModelResults 将当前位置传给 CatalogProductCard 和 CatalogProductCover，实际图片获得 eager/high，其余保持 lazy/auto。追加到 42 张卡片时仍只有一张 eager/high 图片。图片、表格厂商 Logo、原生视频和两种音频已在真实本地 CMS 数据上核对。

## 验证

新回归在修复前因首图仍为 lazy 而失败；修复后 3 个相关文件、18 个用例通过。独立只读审查未发现阻断。Next.js 开发 MCP 返回空 compilation issues、config errors 和 session errors；浏览器核对了图片属性、列表与表格切换、两次追加后的 42 条数据。

最终 lint、typecheck、build、test 均通过。Vitest 为 357 文件、4382 用例；开发与生产模式各 13 个浏览器用例通过，共 26 个。覆盖率 statements 92.62%、branches 89.06%、functions 93.15%、lines 94.69%。配置指定的模块和文件门禁通过；没有全仓统一覆盖率阈值。

## 生产本地测量

以下为 Lighthouse 单次采样，不是线上延迟保证。手机行使用默认模拟慢网及 CPU 限制。媒体来自本地 API 配置的对象存储。

| 页面与设备 | SEO | 性能 | FCP | LCP | TBT | CLS |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 英文目录，桌面，首图调整前 | 100 | 90 | 254 ms | 2043 ms | 0 ms | 0 |
| 英文目录，桌面，首图调整后 | 100 | 95 | 268 ms | 1531 ms | 0 ms | 0 |
| 中文目录，手机，首图调整前 | 100 | 86 | 983 ms | 4226 ms | 5 ms | 0 |
| 中文目录，手机，首图调整后 | 100 | 86 | 962 ms | 4218 ms | 7.5 ms | 0 |

桌面这次采样的 LCP 缩短约 0.51 秒；手机模拟结果没有明显改善，不能声称慢网手机完整页面已经秒开。首图在初始 HTML 中可发现，Lighthouse 的 eager、high priority、初始文档发现三个检查均通过。

同轮 14 个首页、目录和代表详情页的中英文 Lighthouse SEO 均为 100；84 个模型详情页的标题、描述唯一，canonical、双语语言链接、索引许可、Open Graph 图片及结构化数据检查通过。首图调整后的目录 SEO 再次为 100。AITDK 未返回可用结果，评分依据为保存的 Lighthouse JSON。

## 构建证据

使用已安装 Next.js 16.4.2 的 experimental-analyze，完整导出全部 42 个路由。快照为 model-catalog-before-20261104、model-catalog-after-20261104 和 model-catalog-final-20261104。仅统计 client-fs 输出，按 filename 与 source_path 去重后累加 compressed_size；这些是构建归因字节，不是实际网络传输量。

| 路由 | 初始快照 JS 归因字节 | 最终快照 JS 归因字节 |
| --- | ---: | ---: |
| 首页 | 391483 | 391484 |
| 模型目录 | 458646 | 460996 |
| 模型详情 | 460569 | 462919 |
| 控制台用量 | 554329 | 554329 |

中间快照的目录为 460937 字节，首图优先级再增加 59 字节。此前增加的主要功能是详情原生媒体展示。目录本次桌面实际 script 传输约 306 KB；不要用归因字节替代传输统计。其余路由变化记录在原始 JSON 中。

图分析包含 1371 个 client 模块、4662 条有向边。以 seed 0、resolution 1 对同步和异步边的无向投影运行 Louvain，得到 23 个社区；2479 字节存在跨社区来源归因歧义。主要社区为 Base UI、Next/React、通用 UI、Recharts、Zod 和 d3。

针对 186 个 Recharts 模块，对目录的 40 个 client roots 和详情的 41 个 roots 运行同步有向单位容量 min-cut，均无同步可达路径。控制台用量的 31 个 roots 得到一条 cut：core-analytics-page 到 core-usage-trend；源码确认图表是该页面的首屏内容，因此没有采用延迟挂载。首图调整是加载优先级修复，不宣称减少 JavaScript 大小。

## Possible server-only leaks

本轮启发式扫描没有确认的 server-only 实现泄漏。扫描覆盖所有 client-fs 输出及异步模块；30 个认证界面、校验和客户端状态模块属于预期浏览器内容。4 个项目 Server Action 的实现均没有 browser identity 或浏览器实现归因字节，源码从服务端页面或 layout 传入引用；共享 Next/React 引用运行时属于预期协议代码。

完整 Client-dependency scan 表按 Source + client importer、Emitted identity、Routes、Compressed bytes、Disposition + evidence 保存为同级 CMS 工作区 .data/model-catalog/client-dependency-scan.md 和 JSON，共 36 行 suppressed matches。构建导出、分析脚本、原始 Lighthouse、页面检查及截图也保存在该目录。

Evidence gaps：字体、运行时等 not_a_chunk 输出不属于模块可达图；单个 source 可对应多个模块 identity，来源归因不能证明具体 identity 的独立压缩大小；扫描不能证明运行时载荷不存在敏感值。已索引图内没有发现缺失 route/group 或 unsupported 输出导致的额外覆盖缺口。
