# 密钥列表字段核对与验证

日期：2026-11-13（Asia/Singapore）。客户端位于 `main`，本地网关位于 `feat/b-oneaster`；均沿用原分支，无提交或推送。

## 当前行为与范围

本地入口为客户端 9090、nginx 3402、management 3401 和原生网关 3400。原生 `GET /api/token/` 及搜索接口返回脱敏 Key；management 将已脱敏的原生值投影为 nullable `masked_key`，客户端使用 `maskedKey`。只接受首尾各四位、中间十个星号的原生格式，并补 `sk-` 前缀。原生返回明文、缺失或其他格式时不透传；列表不调用密钥揭示接口。客户端对非法 `masked_key` 拒绝响应，防止秘密进入页面。

模型空数组表示不额外限制 Key 的模型范围，复用已发布的 `analytics.filters.allModels` 文案并直接显示文本；有指定型号时保留型号列表弹层。到期时间有值时沿用 `LocalTime`，没有值显示 `--`。当前原生预扣直接更新 `used_quota` 和 `remain_quota`，没有独立 Key 占款元数据；Reserved 保持 `--`。

影响面限于 Key DTO 映射、列表展示、调用方与测试装置、management 元数据、OpenAPI 说明和接入文档；不调整持久化、环境配置、权限、账务计算、异步任务或正式首页。已有其他未提交工作保持原样。

## 回归依据

修复前新增回归用例得到前端 6 失败、28 通过，明确复现脱敏值丢失、非法列表凭据未拦截及全部模型显示空白。management 脱敏透传用例修复前因返回 undefined 失败，修复后通过。

独立只读审查未发现阻断性的运行时或安全问题；发现的旧 `prefix` 测试 mock 已迁移。内部 `prefix` 已改为 `maskedKey`，不保留客户端双字段。

## 已执行检查

| 检查 | 结果 |
| --- | --- |
| `bun run lint` | 通过，架构检查、类型感知检查和格式检查无错误或警告 |
| `bun run typecheck` | 通过 |
| `ONEASTER_E2E_CONTENT=1 bun run build` | 通过；使用 `.next/e2e` 隔离输出，保留运行中开发服务器的 `.next` |
| `bun run test` | 单元用例 4,271 个全部通过；因下述 pricing 覆盖率门禁失败，组合命令退出 1，未进入 smoke |
| `bun run test:unit` | 最终单独重跑同样为 358 文件、4,271 用例通过，覆盖率门禁失败 |
| Key 与调用方聚焦 Vitest | 13 文件、135 用例通过 |
| `bun run test:e2e e2e/console-key-models.spec.ts` | 生产模式 2 用例通过，包含刷新后的脱敏值、实际到期时间、全部模型、Reserved 缺值及 360px 阿语展示 |
| `bun run test:smoke` | 通过；开发模式 12、生产模式 12，共 24 个浏览器冒烟用例 |
| management 类型检查 | `npm run typecheck` 通过 |
| management 聚焦测试 | 3 用例通过 |
| management 完整测试 | 普通 Node 26 执行为 19 通过、1 失败，失败由已有模块类型 warning 污染固定 stderr 断言引起；`NODE_OPTIONS=--disable-warning=MODULE_TYPELESS_PACKAGE_JSON node --test test/management.test.ts` 为 20 用例通过 |
| Next.js 运行时 | `get_compilation_issues` 无 issues，`get_errors` 无配置或会话错误 |

全仓覆盖率：statements **83.78%**、branches **79.79%**、functions **83.47%**、lines **86.21%**。Key service 为 **95.74% / 97.41% / 100% / 97.22%**（同一指标顺序），达到该匹配范围门禁。

未通过的是本次未修改的 pricing 范围：`model-pricing-panel.tsx` branches 75%，门槛 85%；`price-cell.tsx` statements 78.26%、lines 80.48%，门槛均为 90%。未降低阈值或修改这些模块。

## 本地真实服务验证

通过本地管理员账号创建临时无限额 Key，不发起模型调用或付费请求。实际列表返回脱敏值、空模型范围和 `2030-06-01T12:00:00.000Z` 到期时间，不包含明文或独立占款字段。浏览器刷新后显示脱敏值、All models、当地时间 `06/01/2030 20:00:00` 和 Reserved `--`。验证 Key 已通过页面撤销，开发服务器与本地网关继续运行；management 已重载最新实现。

Playwright 缺少当前版本 Chromium 时已安装对应浏览器。首次浏览器装置启动失败后按顺序重跑，不将失败尝试计为通过。单独重跑的浏览器冒烟已通过。
