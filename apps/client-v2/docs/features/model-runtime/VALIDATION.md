# 发布模型运行时验证

此切片在独立 worktree 实施，未修改主仓。模型模块完整单测 33 文件、316 用例通过；范围 lint 为零错误零警告、格式和架构检查通过。覆盖率执行限定 published、service/core、service/payload 的运行时文件，21 文件：statements 96.46%、branches 96.37%、functions 98.7%、lines 98.36%。这是模型切片覆盖率，不代表整仓覆盖率或最终四门。

本工作树依赖快照的全仓 typecheck 未通过：旧 App 尚未传入新的 facets/quotes props，旧 console 测试的 number 用户 ID 与真实 auth string ID 冲突，旧 auth harness 引用已取消字段。输出未包含本切片 owned source 的类型错误。未在这个混合快照运行生产 build、整仓 test 或浏览器 E2E；根集成新的 App seam 后负责真实浏览器验收，不能以此组件测试冒充线上完成。

先红后绿：旧 PublishedModelList 缺少搜索入口，公开行为用例因找不到 searchbox 失败；clipboard helper 返回 false 时，复制操作错误进入成功分支，回归在旧实现失败，修正为依据真实 boolean 反馈后通过。证据在交付 manifest 所列日志。

已覆盖：真实 Core 报价精度与字段剥离、空报价和来源失败分离、Origin/HTTP/JSON/UTF-8/2MiB、5秒连接与正文超时、外部取消/迟到流/清理失败、Next 控制流；真实 CMS search/developer/ids AND、非法枚举与参数、facets 计数和语言；搜索快捷键、组合筛选、分页完整 URL+fragment、安全新窗、fact ID 收藏跨标签和容量/存储异常、复制结果、详情 API/Studio 插槽、非文本模型不展示文本 Try、精确积分估算与语言草稿交接。

## 独立审查 C-1 收藏返回回归

真实 Next 浏览器通过收藏目录的新窗口详情取消收藏后返回，旧实现仍显示旧卡片，无法出现空收藏状态；`/tmp/oneaster-saved-return-browser-before.log` 定向 1 条真实失败。对应 `/tmp/oneaster-saved-return-unit-before.log` 为 1 红、1 绿，证明初始化未校正旧 ids。

现在初始化从浏览器持久化收藏同步 Saved 查询，集合相同时不触发重复导航。两条组件回归覆盖旧链接失效与原分页保留；相关 11 文件 / 190 用例通过，完整 models 浏览器 7/7 通过，见 `/tmp/oneaster-saved-return-unit-after.log` 与 `/tmp/oneaster-saved-return-browser-after.log`。既有分页/安全详情链接测试仅补齐 `[1,10]` 收藏前置，原 query/fragment/分页/安全属性断言不变。

## 目录首次交互与水合

生产 Next 浏览器在暂扣同源 `/_next/` JavaScript 响应时，旧目录的 Task 仍可选择 `image-generation`。放行脚本并完成水合后，该选择被恢复为空，URL 未更新，结果仍为 5 条；期望 1 条的真实回归失败。证据为 `/tmp/oneaster-catalog-hydration-root-cause.log` 和其独立保存的 trace。

新增两条 SSR 组件回归和两条真实页面回归都在修复前因控件未禁用而失败，分别记录于 `/tmp/oneaster-catalog-hydration-unit-before.log`、`/tmp/oneaster-catalog-hydration-browser-before.log`。页面测试以请求响应闸门控制初始脚本，不使用固定等待、重试或提高超时。

现有位置订阅以独立服务端快照标识水合状态，搜索、六个筛选/排序控件、收藏、重置和卡片收藏仅在事件处理可用后启用。真实浏览器验证脚本仍被暂扣时可以打开原生详情新窗口，分页仍保留完整原生链接；放行后第一次 Task 操作保留 limit、重置 page 并显示真实过滤结果。空结果页的两处重置也覆盖相同边界。

修复后模型模块单测 12 文件 / 192 用例通过；完整 models 浏览器 9/9 通过，包含原先失败的筛选旅程。日志为 `/tmp/oneaster-catalog-hydration-models-unit.log` 和 `/tmp/oneaster-catalog-hydration-browser-after.log`。完整 lint（架构、类型感知 oxlint 零错误零警告、oxfmt）与 typecheck 通过；浏览器入口前后均完成生产构建。此次定向单测未单独采集覆盖率，整仓四门和全量浏览器由根集成后执行。既有交互断言未修改。
