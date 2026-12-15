# 全仓测试质量清理记录（2026-11-02）

## 扫描范围

按 `workflow:test` 技能核对测试能否发现目标行为错误、预期是否独立，以及是否提供独立保障。起始版本为 `e51f217`，当时工作区干净。对 1,704 个 Git 跟踪文件完成测试入口搜索，并核对 `package.json`、Vitest/Playwright 配置、架构检查和测试辅助设施；没有只按文件名或覆盖率重叠批量删除。

439 个活跃测试文件均逐文件审阅，并为清理候选核对相关实现和保留覆盖；其中包括 351 个 Vitest 文件、82 个常规 Playwright 文件和 6 个真实服务 Playwright 文件。另审阅 8 个历史验收脚本；其 README 明确仅归档、不属于当前验收入口，因此保留且未执行。

| 目录 | 活跃测试文件数 |
| --- | ---: |
| `src/app` | 27 |
| `src/components` | 22 |
| `src/i18n` | 13 |
| `src/lib` | 18 |
| `src/modules` | 234 |
| `scripts` | 33 |
| `deploy` | 4 |
| `e2e`（含真实服务入口） | 88 |
| 合计 | 439 |

只修改测试、测试装置和本清理记录；应用实现、公共接口、HTTP/DTO、持久化、依赖和覆盖率门禁均未调整。保留独立边界、异常、身份隔离、竞态、取消、卸载和资源释放保障，保留发布协议值与跨语言数据不变量测试。

工作过程中，现有提交 `913980e` 与 `2b5b9ab` 先后纳入测试清理。继续保留这些提交，按起始版本核对完整差异；测试清理阶段没有执行提交、推送或发布命令。本记录在用户随后授权同步 `main` 时补交。

## 删除、合并与保留覆盖

删除 11 个无效或重复用例：10 个单测用例和 1 个浏览器用例。另减少 9 个重复参数实例，Vitest 实际执行数由 4,312 降至 4,293。

| 删除位置与目标 | 依据及保留覆盖 |
| --- | --- |
| `auth-form-core-validation.test.tsx`：登录用户名空白保持 | 与 `auth-form.test.tsx` 的短密码提交用例相同入口和输入规则；后者继续验证原样参数、清密码、去重和不落盘。 |
| `auth-form-feedback.test.tsx`：六字符注册密码 | 同文件纠错提交用例仍以 `reader/abc123` 核对完整提交参数，另保留注册成功加载状态用例。 |
| `payment-resume.test.tsx`：未付款列表无恢复入口 | 合并至 `payment-order-recovery.test.tsx`；将初始不触发加载的独有断言一并迁入。 |
| `payment-pages.test.tsx`：unknown 创建结果不导航 | 合并至 `payment-new-tab.test.tsx`；保留待定状态、按钮可用、关闭空白页，并迁入禁止 checkout replace、页面导航和路由 push 的断言。 |
| `home-animation-state.test.ts`：初始后台页暂停 | 紧邻 H-B05 完整包含原输入、动作和断言，并验证再次隐藏。 |
| `showcase-interaction.test.ts`：两项 440px/40px 几何 | 几何完全来自测试装置硬编码的 `getBoundingClientRect`；真实 CSS 没有参与。导航和选中状态仍由同文件 dots/scroll 用例验证，真实几何保留在 `e2e/home.spec.ts`；同步删除仅供这些用例使用的 `faces` 装置字段。 |
| `model-documentation.test.tsx`：supplemental integration 命名 | 主要验证测试自己创建的 primary section；真实组件不显示补充集成的契约由 `model-structure.test.tsx` 更完整保护。 |
| `minimax-service.test.ts`：ASR 文件字节匹配 | 当前钱包契约不提供 ASR，调用在模型不可用处分支退出，未进入字节匹配。保留同文件模型不可用与零上游调用断言、WAV 输入验证及只读恢复测试。 |
| `studio-chat-tools.test.tsx`：完成后无编辑/导出/再生成 | 同层 `studio-panel.test.tsx` 的流式完成和下一轮上下文用例完整覆盖这些禁止入口和请求约束。 |
| `e2e/locales.spec.ts`：旧德语 UTC tooltip | 当前时间契约使用紧凑本地日期；更强的 `core-usage-locale.spec.ts` 保留固定时钟/时区、精确日期、GMT 提示、分组数字和真实图表交互。 |

重复参数处理：

- `conversation-transitions.test.ts`：三个仅 `Error.message` 不同、被测逻辑不读取 message 的失败实例合并为一个，保留保存失败后的当前草稿保护。
- `studio-browser-client.test.ts`：四个 JSON 响应在 MIME 处就拒绝，未触达其声称的 DTO 字段；合并为一个明确的 JSON 不能替代 NDJSON 流测试。
- `studio-boundaries.test.ts`：三个 JSON 提交响应未产生 SSE 完成事件；合并为一个 JSON 不能替代聊天事件流测试。实际事件、run 字段及完成原因校验用例保留。
- `media-generation-input.test.ts`：删除完全相同的 `durationSeconds: 0` 参数行。
- `get-import-boundary-failure.test.ts`：删除输入、入口和期望完全相同的重复私有 auth 路径参数行。

还清理了固定 mock 状态、自建字符串编码、自造 Promise 回调、fixture 自身值、同一可见性重复检查、空数组后的不可达断言，以及不可能被当前输入触发的空对象污染属性断言。删除 `locale-provider.test.tsx` 中已有 `locale-messages.test.ts` 等效保护的消息键遍历，保留 locale guard 检查；移除架构测试对自己声明的文件名后缀和 UUID 测试对自己设定的替身属性检查。SEO 浏览器测试中两个不可达的无 origin 分支移除，未配置 origin 的行为继续由 sitemap 和 metadata 单测保护。

## 有价值测试的改写

- 五个控制台认证页面由“返回非空”改为核对经过认证的 owner ID、issuer 和实际私有读取参数；匿名、恢复中及不可用状态继续禁止私有读取，并补齐支付能力与订单读取入口。
- `money`、HTTP IP、焦点和语言旅程移除旧支付禁用预期，账户流水走 `/console/billing/ledger`，订单列表仍走 `/console/recharges`。精度、键盘、刷新、分页和语言场景保留。
- Header 与语言旅程核对外部文档链接的准确地址，用实际站内首页或模型入口继续验证导航、刷新和历史，不再点击外站后期待本站路由。
- SEO 旅程核对 `zh-CN` hreflang，并读取全部 16 个 sitemap 分片，保留实际 canonical URL、私有路径、去重和 robots 约束。
- 焦点装置使用当前 Category/视图控件，对普通蓝色、FAQ 的主题 ring 和无效认证字段的红色分别给出精确颜色预期；2px 实线、`:focus-visible`、边框及阴影稳定断言均保留。
- 首页相同 hash 滚动测试先等待 React 流式隐藏传输容器收敛为唯一节点；未使用 `.first()` 屏蔽最终重复 ID。首页动画标题按可访问名称检查，其两层装饰文字不再被当作重复文案。
- 三个真实服务旅程同步当前语言 tabs、登录确认弹窗和账号本地历史契约；保留 CMS 原始代码、真实剪贴板、账号登录和禁止私有预读/执行保障。

## 故障探测证据

在临时副本将 dashboard 的认证判断改成始终返回恢复边界：原测试 10 项仍通过；新测试 9 项通过、1 项准确失败，失败点为缺失已验证 owner 的边界属性。正常实现下新测试 10 项通过。临时副本已删除，生产页面文件前后 SHA256 相同。

浏览器基线复现了金额场景 4 个语言的旧“支付已禁用”断言失败，以及旧文档导航、台账、控件与 sitemap 预期的失败。根据现行文档、实际生产者和独立保留覆盖修正测试，没有修改产品来迁就断言。

## 最终验证

使用当前 `package.json` 与安装依赖规定的 Bun 1.4.4；没有升级依赖。修改前在沙箱内遇到临时端口监听权限限制，沙箱外完整基线为 351 文件、4,312 项通过；最终门禁也在允许本机监听的环境执行。

| 检查 | 实际结果 |
| --- | --- |
| 受影响单测初检 | 28 个文件、467 项通过；当时未采集覆盖率。 |
| `bun run lint` | 架构、类型感知 oxlint、格式检查通过，零错误和警告。 |
| `bun run typecheck` | 应用与部署 TypeScript 检查通过。 |
| `bun run build` | Next.js 生产构建通过。 |
| `bun run test` | 351 个文件、4,293 个单测通过；开发和生产浏览器冒烟各 12 项，共 24 项通过。 |
| 8 个定向浏览器文件 | 最后一轮 56 项通过、1 项因动画标题双层装饰文字的文本预期失败；改为精确的可访问名称断言后，该项单独复跑通过。合计 57 个不同场景均取得通过证据。 |
| 真实服务配置收集 | `bun run test:e2e --real-service --list` 通过；只收集，没有执行外部服务旅程。 |
| 差异与扫描清单 | `git diff --check` 通过；439 项台账与 Git 跟踪测试入口逐一匹配，无遗漏或重复。 |

定向浏览器命令为 `bun run test:e2e e2e/architecture-seo.spec.ts e2e/money.spec.ts e2e/http-ip.spec.ts e2e/focus-styles.spec.ts e2e/header.spec.ts e2e/locales.spec.ts e2e/core-usage-locale.spec.ts e2e/home.spec.ts --workers=2`。最后一项复跑使用 `bun run test:e2e e2e/architecture-seo.spec.ts --grep 'language navigation and Router Cache' --workers=1`。

Vitest 配置采集范围内的覆盖率及覆盖数量前后完全一致：

| 指标 | 清理前 | 清理后 |
| --- | --- | --- |
| Statements | 91.88%（10887/11848） | 91.88%（10887/11848） |
| Branches | 87.97%（9574/10883） | 87.97%（9574/10883） |
| Functions | 91.99%（2849/3097） | 91.99%（2849/3097） |
| Lines | 94.22%（9619/10209） | 94.22%（9619/10209） |

配置内全部覆盖率门禁通过，没有缩窄采集范围或降低阈值。覆盖率不变仅作运行证据，删除依据仍为上述行为与契约核对。

完成独立只读复核，按起始版本到当前工作树检查 41 个测试及装置文件，没有发现误删独立保障或产品实现变更。完整临时日志、逐文件台账及隔离故障验证记录位于 `/tmp/oneaster-test-audit/`。

本次没有执行全量 Playwright、真实外部 CMS/Core 旅程、历史归档验收或供应商付费调用；不将静态审阅和测试收集称为这些检查通过。浏览器冒烟日志保留了既有的 Next standalone 启动提示，未影响实际用例结果。

## 全部扫描文件

<details>
<summary>439 个活跃测试文件</summary>

```text
deploy/lib/__test__/config.test.ts
deploy/lib/__test__/deploy-lock.test.ts
deploy/lib/__test__/docker-health.test.ts
deploy/lib/__test__/docker-lifecycle.test.ts
e2e/architecture-seo.spec.ts
e2e/auth-bff.spec.ts
e2e/auth-fast-login.spec.ts
e2e/auth-isolation.spec.ts
e2e/auth-validation.spec.ts
e2e/auth.spec.ts
e2e/back-to-top.spec.ts
e2e/branding.spec.ts
e2e/browser-infrastructure.spec.ts
e2e/carousel-expansion.spec.ts
e2e/carousel-initialization.spec.ts
e2e/catalog-cards.spec.ts
e2e/catalog-loading.spec.ts
e2e/catalog-views.spec.ts
e2e/cms-reference.spec.ts
e2e/console-api-connection.spec.ts
e2e/console-docs.spec.ts
e2e/console-entry.spec.ts
e2e/console-key-controls.spec.ts
e2e/console-key-creation.spec.ts
e2e/console-key-models.spec.ts
e2e/console-key-selection.spec.ts
e2e/console-recovery.spec.ts
e2e/console-refresh.spec.ts
e2e/console.spec.ts
e2e/content-feedback.spec.ts
e2e/core-usage-locale.spec.ts
e2e/docs.spec.ts
e2e/faq-shared.spec.ts
e2e/featured-models.spec.ts
e2e/focus-styles.spec.ts
e2e/footer-models.spec.ts
e2e/header.spec.ts
e2e/home-api-controls.spec.ts
e2e/home-entry.spec.ts
e2e/home-model-cards.spec.ts
e2e/home-visual.spec.ts
e2e/home.spec.ts
e2e/html-hydration.spec.ts
e2e/http-ip.spec.ts
e2e/hydration.spec.ts
e2e/image-reference.spec.ts
e2e/image-workspace.spec.ts
e2e/language-refresh.spec.ts
e2e/layout.spec.ts
e2e/llms.spec.ts
e2e/locales.spec.ts
e2e/media-audio.spec.ts
e2e/media-creation-controls.spec.ts
e2e/media-creation-recovery.spec.ts
e2e/media-creation.spec.ts
e2e/media-recovery.spec.ts
e2e/media-studio.spec.ts
e2e/model-capabilities.spec.ts
e2e/model-content-width.spec.ts
e2e/model-detail-content-visibility.spec.ts
e2e/model-detail-header.spec.ts
e2e/model-detail-labels.spec.ts
e2e/model-detail-layout.spec.ts
e2e/model-detail.spec.ts
e2e/model-developer-logo.spec.ts
e2e/model-preview-privacy.spec.ts
e2e/models.spec.ts
e2e/money.spec.ts
e2e/native-content.spec.ts
e2e/payments.spec.ts
e2e/pricing.spec.ts
e2e/public-accessibility.spec.ts
e2e/public-fonts.spec.ts
e2e/public-media.spec.ts
e2e/real/cms-ha.real.ts
e2e/real/documentation.real.ts
e2e/real/journeys.real.ts
e2e/real/preview.real.ts
e2e/real/studio-auth.real.ts
e2e/real/studio.real.ts
e2e/session-playground.spec.ts
e2e/ssr.spec.ts
e2e/studio-clear-history.spec.ts
e2e/studio-controls.spec.ts
e2e/studio-output-completion.spec.ts
e2e/studio-public-login.spec.ts
e2e/studio-scroll.spec.ts
e2e/studio-storage.spec.ts
e2e/studio-stream-loading.spec.ts
e2e/studio-temperature.spec.ts
e2e/studio.spec.ts
e2e/table-style.spec.ts
scripts/__test__/assert-port-available.test.ts
scripts/__test__/auth-coverage-contract.test.ts
scripts/__test__/auth-entry-bundles.test.ts
scripts/__test__/auth-module-boundary.test.ts
scripts/__test__/format-staged-documentation.test.ts
scripts/__test__/get-import-boundary-failure.test.ts
scripts/__test__/module-directory-contract.test.ts
scripts/__test__/next-config.test.ts
scripts/__test__/public-route-bundle.test.ts
scripts/__test__/source-dependencies.test.ts
scripts/__test__/start-dev-proxy.test.ts
scripts/__test__/stop-process.test.ts
scripts/content-e2e/__test__/browser-build-reuse.test.ts
scripts/content-e2e/__test__/browser-regression-selection.test.ts
scripts/content-e2e/__test__/browser-test-plans.test.ts
scripts/content-e2e/__test__/content-http.test.ts
scripts/content-e2e/__test__/process-lifecycle.test.ts
scripts/lib/__test__/docker-image-verification.test.ts
scripts/lib/__test__/docker-release.test.ts
scripts/lib/__test__/release-workspace.test.ts
scripts/media-studio-e2e/__test__/media-http-fixture.test.ts
scripts/real-service-e2e/__test__/application-alerts.test.ts
scripts/real-service-e2e/__test__/billing-readonly.test.ts
scripts/real-service-e2e/__test__/config.test.ts
scripts/real-service-e2e/__test__/native-cms-admin.test.ts
scripts/real-service-e2e/__test__/native-content-http.test.ts
scripts/real-service-e2e/__test__/native-publication.test.ts
scripts/real-service-e2e/__test__/native-reference-media.test.ts
scripts/real-service-e2e/__test__/payment-guard.test.ts
scripts/real-service-e2e/__test__/preview-config.test.ts
scripts/real-service-e2e/__test__/preview-cookie.test.ts
scripts/real-service-e2e/__test__/preview-exit.test.ts
scripts/studio-e2e/__test__/studio-upstream.test.ts
src/app/[locale]/(site)/__test__/published-pages.test.tsx
src/app/[locale]/(site)/models/[modelId]/__test__/published-model-routes.test.tsx
src/app/[locale]/(site)/models/__test__/published-model-catalog-route.test.tsx
src/app/[locale]/console/__test__/billing-action-refresh.test.tsx
src/app/[locale]/console/__test__/console-auth-boundary.test.tsx
src/app/[locale]/console/__test__/console-issuer-boundary.test.tsx
src/app/[locale]/console/__test__/console-loading.test.tsx
src/app/[locale]/console/__test__/console-page-auth.test.ts
src/app/[locale]/console/__test__/console-recovery-navigation.test.tsx
src/app/[locale]/console/__test__/console-server-refresh.test.tsx
src/app/__test__/sitemap-cms-contract.test.ts
src/app/__test__/sitemap.test.ts
src/app/_actions/__test__/content-language-outage.test.ts
src/app/_actions/__test__/content-language.test.ts
src/app/api/console/requests/export/__test__/route.test.ts
src/app/api/content-models/__test__/route.test.ts
src/app/api/content-preview/__test__/preview-route.test.ts
src/app/api/media-studio/__test__/media-body.test.ts
src/app/api/media-studio/__test__/media-generation-http.test.ts
src/app/api/media-studio/__test__/media-http.test.ts
src/app/api/media-studio/__test__/reference-body.test.ts
src/app/api/media-studio/__test__/reference-http.test.ts
src/app/api/media-studio/__test__/transcription-body.test.ts
src/app/api/media-studio/__test__/transcription-http.test.ts
src/app/api/studio/__test__/studio-body.test.ts
src/app/api/studio/__test__/studio-http.test.ts
src/app/health/__test__/health-routes.test.ts
src/components/content/__test__/content-empty.test.tsx
src/components/content/__test__/content-rich-text-ssr.test.ts
src/components/content/__test__/content-rich-text.test.tsx
src/components/content/__test__/native-rich-text.test.ts
src/components/content/__test__/parse-public-rich-text.test.ts
src/components/data-table/__test__/table-pagination.test.tsx
src/components/layout/__test__/site-footer.test.tsx
src/components/layout/__test__/site-frame.test.tsx
src/components/layout/__test__/site-header.test.tsx
src/components/layout/__test__/site-session.test.tsx
src/components/layout/__test__/wordmark.test.tsx
src/components/ui/__test__/animated-number.test.tsx
src/components/ui/__test__/back-to-top.test.tsx
src/components/ui/__test__/button-link.test.tsx
src/components/ui/__test__/button.test.tsx
src/components/ui/__test__/chart-tooltip-content.test.tsx
src/components/ui/__test__/dialog.test.tsx
src/components/ui/__test__/input.test.tsx
src/components/ui/__test__/local-time.test.tsx
src/components/ui/__test__/refresh-button.test.tsx
src/components/ui/__test__/spinner.test.tsx
src/components/ui/__test__/toast.test.tsx
src/i18n/__test__/app-locale-provider.test.tsx
src/i18n/__test__/content-i18n.server.test.ts
src/i18n/__test__/interface-publication.test.ts
src/i18n/__test__/language-contract.test.ts
src/i18n/__test__/language-selection.test.tsx
src/i18n/__test__/locale-messages.test.ts
src/i18n/__test__/localized-layout.test.tsx
src/i18n/__test__/message-contract-v11.test.ts
src/i18n/__test__/message-contract-v3.test.ts
src/i18n/__test__/message-contract-v4.test.ts
src/i18n/__test__/message-contract.test.ts
src/i18n/__test__/proxy-languages.test.ts
src/i18n/__test__/runtime-language-provider.test.tsx
src/lib/__test__/animate-number.test.ts
src/lib/__test__/cn.test.ts
src/lib/__test__/copy-text.test.ts
src/lib/__test__/create-uuid.test.ts
src/lib/__test__/credits.test.ts
src/lib/__test__/navigation-state.test.tsx
src/lib/__test__/parse-money-cents.test.ts
src/lib/__test__/use-money-input.test.ts
src/lib/__test__/validation.test.ts
src/lib/content/__test__/content-aggregate.test.ts
src/lib/content/__test__/content-envelope.test.ts
src/lib/content/__test__/content-export.test.ts
src/lib/content/__test__/content-origin.test.ts
src/lib/content/__test__/content-transport.test.ts
src/lib/content/__test__/read-available-content.test.ts
src/lib/i18n/__test__/locale-provider.test.tsx
src/lib/i18n/__test__/localized-date.test.tsx
src/lib/seo/__test__/page-metadata.test.ts
src/modules/auth/__test__/account-session-storage-cleanup.test.tsx
src/modules/auth/__test__/auth-account-menu.test.tsx
src/modules/auth/__test__/auth-credential-validation.test.ts
src/modules/auth/__test__/auth-error-message.test.tsx
src/modules/auth/__test__/auth-form-core-validation.test.tsx
src/modules/auth/__test__/auth-form-feedback.test.tsx
src/modules/auth/__test__/auth-form-retry.test.tsx
src/modules/auth/__test__/auth-form.test.tsx
src/modules/auth/__test__/auth-localized-feedback.test.tsx
src/modules/auth/__test__/auth-page.test.tsx
src/modules/auth/__test__/auth-session-status.test.tsx
src/modules/auth/__test__/call-auth-action.test.ts
src/modules/auth/__test__/get-auth-return-to.test.ts
src/modules/auth/__test__/published-v4-registration-copy.test.tsx
src/modules/auth/__test__/use-auth-form.test.ts
src/modules/auth/screen/__test__/auth-screen-availability.test.tsx
src/modules/auth/screen/__test__/auth-screen-notifications.test.tsx
src/modules/auth/screen/__test__/auth-screen-restoration.test.tsx
src/modules/auth/screen/__test__/auth-screen-session.test.tsx
src/modules/auth/screen/__test__/auth-screen.test.tsx
src/modules/auth/service/__test__/auth-client-address.server.test.ts
src/modules/auth/service/__test__/core-login-regression.server.test.ts
src/modules/auth/service/__test__/core-registration.server.test.ts
src/modules/auth/service/__test__/create-auth-request.server.test.ts
src/modules/auth/service/__test__/create-auth-service.server.test.ts
src/modules/auth/service/__test__/create-auth-session-operations.server.test.ts
src/modules/auth/service/__test__/create-session-cookie.server.test.ts
src/modules/auth/service/__test__/login-identity-binding.server.test.ts
src/modules/auth/service/__test__/next-auth-adapters.server.test.ts
src/modules/auth/service/__test__/parse-auth-bundle.server.test.ts
src/modules/auth/service/__test__/read-auth-config.server.test.ts
src/modules/auth/service/__test__/validate-auth-input.server.test.ts
src/modules/auth/store/__test__/auth-mutation-race.test.ts
src/modules/auth/store/__test__/auth-provider.test.tsx
src/modules/auth/store/__test__/auth-visibility-recovery.test.ts
src/modules/auth/store/__test__/create-auth-controller.test.ts
src/modules/auth/store/__test__/request-auth-lock.test.ts
src/modules/cms-model-page/__test__/content-export.test.ts
src/modules/cms-model-page/__test__/example-media.test.tsx
src/modules/cms-model-page/__test__/model-documentation.test.tsx
src/modules/cms-model-page/__test__/model-pricing.test.tsx
src/modules/cms-model-page/__test__/model-structure.test.tsx
src/modules/cms-model-page/__test__/no-mock-reference.test.tsx
src/modules/console/__test__/console-documentation-links.test.tsx
src/modules/console/__test__/console-mobile-menu.test.tsx
src/modules/console/__test__/console-resource.test.tsx
src/modules/console/__test__/console-routes.test.ts
src/modules/console/account/__test__/console-account-provider.test.tsx
src/modules/console/analytics/__test__/core-request-table.test.tsx
src/modules/console/analytics/__test__/core-usage-trend-rendering.test.tsx
src/modules/console/analytics/__test__/core-usage-trend.test.tsx
src/modules/console/analytics/__test__/usage-export-lifecycle.test.tsx
src/modules/console/analytics/__test__/usage-request-time.test.tsx
src/modules/console/analytics/service/__test__/analytics-bucket-regressions.server.test.ts
src/modules/console/analytics/service/__test__/core-analytics.server.test.ts
src/modules/console/analytics/service/__test__/export-requests.server.test.ts
src/modules/console/billing/__test__/billing-service.server.test.ts
src/modules/console/billing/__test__/ledger-input-regressions.server.test.ts
src/modules/console/billing/__test__/payment-intent-storage.test.ts
src/modules/console/billing/__test__/payment-new-tab.test.tsx
src/modules/console/billing/__test__/payment-order-monitor.test.ts
src/modules/console/billing/__test__/payment-order-recovery.test.tsx
src/modules/console/billing/__test__/payment-order-status.test.tsx
src/modules/console/billing/__test__/payment-pages.test.tsx
src/modules/console/billing/__test__/payment-resume.test.tsx
src/modules/console/billing/__test__/payment-return-dialog.test.tsx
src/modules/console/billing/__test__/payment-selection-flow.test.tsx
src/modules/console/billing/__test__/payment-stablecoins.test.tsx
src/modules/console/billing/__test__/payment-values.test.ts
src/modules/console/billing/__test__/payments.server.test.ts
src/modules/console/billing/__test__/wallet-pages.test.tsx
src/modules/console/keys/__test__/core-api-connection.server.test.ts
src/modules/console/keys/__test__/core-api-connection.test.tsx
src/modules/console/keys/__test__/core-key-budget.test.tsx
src/modules/console/keys/__test__/core-key-list-models.test.tsx
src/modules/console/keys/__test__/core-key-model-picker.test.tsx
src/modules/console/keys/__test__/core-key-models-service.test.ts
src/modules/console/keys/__test__/core-keys-page.test.tsx
src/modules/console/keys/__test__/core-keys-refresh.test.tsx
src/modules/console/keys/__test__/core-keys-service.server.test.ts
src/modules/console/keys/__test__/core-keys-toolbar.test.tsx
src/modules/console/keys/__test__/key-local-time.test.tsx
src/modules/console/keys/__test__/new-key-secret.test.tsx
src/modules/console/service/__test__/console-owner.server.test.ts
src/modules/console/service/__test__/console-request.server.test.ts
src/modules/docs/__test__/docs-interactions.test.tsx
src/modules/docs/__test__/document-body-budget.test.ts
src/modules/docs/__test__/document-code-contract.test.ts
src/modules/docs/__test__/published-document-page.test.tsx
src/modules/docs/__test__/published-documents.server.test.ts
src/modules/docs/__test__/published-model-guides.server.test.ts
src/modules/docs/__test__/published-model-guides.test.tsx
src/modules/home/__test__/animation.test.ts
src/modules/home/__test__/carousel-drag.test.ts
src/modules/home/__test__/carousel.test.ts
src/modules/home/__test__/featured-entry.test.ts
src/modules/home/__test__/home-animation-state.test.ts
src/modules/home/__test__/home-locale-hydration.test.tsx
src/modules/home/__test__/home-page.test.tsx
src/modules/home/__test__/published-featured-models.test.tsx
src/modules/home/__test__/published-home-model-media.test.ts
src/modules/home/__test__/published-home-page.test.tsx
src/modules/home/__test__/published-home-quotes.test.tsx
src/modules/home/__test__/published-home.server.test.ts
src/modules/home/__test__/showcase-interaction.test.ts
src/modules/home/__test__/showcase.test.tsx
src/modules/home/carousel/__test__/get-carousel-expand-delay.test.ts
src/modules/media-studio/__test__/audio-artifacts.test.tsx
src/modules/media-studio/__test__/audio-generation-form.test.tsx
src/modules/media-studio/__test__/audio-input.test.ts
src/modules/media-studio/__test__/image-generation-input.test.ts
src/modules/media-studio/__test__/image-workspace.test.tsx
src/modules/media-studio/__test__/kie-capabilities.test.ts
src/modules/media-studio/__test__/media-artifacts.test.ts
src/modules/media-studio/__test__/media-generation-browser.test.ts
src/modules/media-studio/__test__/media-generation-form.test.tsx
src/modules/media-studio/__test__/media-generation-input.test.ts
src/modules/media-studio/__test__/media-generation-recovery.test.tsx
src/modules/media-studio/__test__/media-generation-service.test.ts
src/modules/media-studio/__test__/media-generation-session.test.tsx
src/modules/media-studio/__test__/media-generation-transport.test.ts
src/modules/media-studio/__test__/media-history-observation.test.tsx
src/modules/media-studio/__test__/media-intent-storage.test.ts
src/modules/media-studio/__test__/media-panel.test.tsx
src/modules/media-studio/__test__/media-service.test.ts
src/modules/media-studio/__test__/media-task-observer.test.tsx
src/modules/media-studio/__test__/media-transport.test.ts
src/modules/media-studio/__test__/media-trial-access.test.tsx
src/modules/media-studio/__test__/minimax-generation.test.ts
src/modules/media-studio/__test__/minimax-service.test.ts
src/modules/media-studio/__test__/public-media.test.tsx
src/modules/media-studio/__test__/reference-image-reset.test.tsx
src/modules/media-studio/__test__/reference-upload.test.ts
src/modules/media-studio/__test__/seedance25.test.ts
src/modules/media-studio/__test__/session-playground.test.ts
src/modules/media-studio/__test__/visual-generation-form.test.tsx
src/modules/model-content/__test__/asset-path-contract.test.ts
src/modules/model-content/__test__/blank-input-contract.test.ts
src/modules/model-content/__test__/config.test.ts
src/modules/model-content/__test__/content-contract.test.ts
src/modules/model-content/__test__/documentation-assets.test.ts
src/modules/model-content/__test__/playground-json.test.ts
src/modules/model-content/__test__/playground-validation.test.ts
src/modules/model-content/__test__/preview-grant.test.ts
src/modules/model-content/__test__/preview-media.test.ts
src/modules/model-content/__test__/variant-constraints.test.ts
src/modules/model-content/__test__/variant-inputs.test.ts
src/modules/model-content/__test__/variant-required.test.ts
src/modules/models/__test__/deferred-popover.test.tsx
src/modules/models/__test__/lightweight-catalog.test.ts
src/modules/models/__test__/model-pricing-data.test.ts
src/modules/models/capabilities/__test__/capability-loading.test.tsx
src/modules/models/capabilities/__test__/capability-retry.test.tsx
src/modules/models/capabilities/__test__/model-capabilities.test.tsx
src/modules/models/catalog/__test__/catalog-shortcut.test.tsx
src/modules/models/catalog/__test__/load-catalog-page.test.ts
src/modules/models/integration/__test__/model-integration-browser.test.tsx
src/modules/models/integration/__test__/use-integration-examples.test.tsx
src/modules/models/pricing/__test__/model-pricing-capabilities.test.tsx
src/modules/models/pricing/__test__/model-pricing-panel.test.tsx
src/modules/models/pricing/__test__/model-pricing-placeholders.test.tsx
src/modules/models/pricing/__test__/model-pricing-table.test.tsx
src/modules/models/pricing/__test__/price-amount.test.tsx
src/modules/models/pricing/__test__/price-cell-retry.test.tsx
src/modules/models/pricing/__test__/pricing-data.test.ts
src/modules/models/published/__test__/model-documentation-date-labels.test.ts
src/modules/models/published/__test__/published-actions.test.tsx
src/modules/models/published/__test__/published-model-detail-behavior.test.tsx
src/modules/models/published/__test__/published-model-explorer.test.tsx
src/modules/models/published/__test__/published-model-filters.test.tsx
src/modules/models/published/__test__/published-model-footer.test.tsx
src/modules/models/published/__test__/published-model-hydration.test.tsx
src/modules/models/published/__test__/published-model-navigation-race.test.tsx
src/modules/models/published/__test__/published-model-pages.test.tsx
src/modules/models/published/__test__/published-model-results.test.tsx
src/modules/models/published/__test__/published-model-seo.test.ts
src/modules/models/published/__test__/published-model-tabs.test.tsx
src/modules/models/published/__test__/published-navigation.test.ts
src/modules/models/published/__test__/published-pricing.test.tsx
src/modules/models/service/cms/__test__/documentation-media.test.ts
src/modules/models/service/cms/__test__/model-footer.test.ts
src/modules/models/service/cms/__test__/model-preview-response-body.test.ts
src/modules/models/service/cms/__test__/model-preview-response.test.ts
src/modules/models/service/cms/__test__/native-parameter-showcase-regressions.test.ts
src/modules/models/service/cms/__test__/published-model-documentation.test.ts
src/modules/models/service/cms/__test__/published-model-media.test.ts
src/modules/models/service/cms/__test__/published-model-reader.test.ts
src/modules/models/service/cms/__test__/published-model-runtime-query.test.ts
src/modules/models/service/cms/__test__/read-model-documentation.test.ts
src/modules/models/service/cms/__test__/read-model-integrations.test.ts
src/modules/models/service/cms/__test__/source-metadata.test.ts
src/modules/models/service/core/__test__/model-catalog.test.ts
src/modules/models/service/core/__test__/public-media-catalog.test.ts
src/modules/models/service/core/__test__/public-model-pricing.test.ts
src/modules/models/service/core/__test__/public-model-quotes.test.ts
src/modules/models/service/core/__test__/quote-response-boundaries.test.ts
src/modules/site/__test__/published-site.server.test.ts
src/modules/site/__test__/site-layout.test.tsx
src/modules/studio/__test__/complete-studio-turn.test.ts
src/modules/studio/__test__/conversation-activity.test.ts
src/modules/studio/__test__/conversation-coordinator.test.ts
src/modules/studio/__test__/conversation-rename.test.ts
src/modules/studio/__test__/conversation-retention.test.ts
src/modules/studio/__test__/conversation-retry.test.ts
src/modules/studio/__test__/conversation-transitions.test.ts
src/modules/studio/__test__/studio-browser-client.test.ts
src/modules/studio/__test__/studio-browser-injected-client.test.ts
src/modules/studio/__test__/studio-browser-transport.test.ts
src/modules/studio/__test__/studio-chat-tools.test.tsx
src/modules/studio/__test__/studio-context-window.test.ts
src/modules/studio/__test__/studio-domain.test.ts
src/modules/studio/__test__/studio-key-restoration.test.tsx
src/modules/studio/__test__/studio-loading-feedback.test.tsx
src/modules/studio/__test__/studio-message-content.test.tsx
src/modules/studio/__test__/studio-output-completion.test.tsx
src/modules/studio/__test__/studio-panel-isolation.test.tsx
src/modules/studio/__test__/studio-panel.test.tsx
src/modules/studio/__test__/studio-parameters.test.tsx
src/modules/studio/__test__/studio-request-inspector.test.tsx
src/modules/studio/__test__/studio-session.test.ts
src/modules/studio/__test__/studio-stream-client.test.ts
src/modules/studio/__test__/studio-stream-loading.test.ts
src/modules/studio/__test__/studio-viewport.test.tsx
src/modules/studio/conversations/__test__/conversation-repository.test.ts
src/modules/studio/domain/__test__/studio-format-boundaries.test.ts
src/modules/studio/service/__test__/core-chat-errors.test.ts
src/modules/studio/service/__test__/core-chat.test.ts
src/modules/studio/service/__test__/session-playground.test.ts
src/modules/studio/service/__test__/studio-boundaries.test.ts
src/modules/studio/service/__test__/studio-identity.test.ts
src/modules/studio/service/__test__/studio-model-alias.test.ts
src/modules/studio/service/__test__/studio-sdk-service.test.ts
src/modules/studio/service/__test__/studio-service.test.ts
src/modules/studio/service/__test__/studio-transport.test.ts
```

</details>

<details>
<summary>8 个归档验收脚本</summary>

```text
docs/history/pr6-model-pages-2026-10-23/model-content-audit-checks.mjs
docs/history/pr6-model-pages-2026-10-23/review-release-accessibility.mjs
docs/history/pr6-model-pages-2026-10-23/review-scrollable-contrast.mjs
docs/history/pr6-model-pages-2026-10-23/review-solid-text-contrast.mjs
docs/history/pr6-model-pages-2026-10-23/run-model-content-acceptance.mjs
docs/history/pr6-model-pages-2026-10-23/run-model-preview-release-acceptance.mjs
docs/history/pr6-model-pages-2026-10-23/run-model-release-acceptance.mjs
docs/history/pr6-model-pages-2026-10-23/run-model-structure-acceptance.mjs
```

</details>
