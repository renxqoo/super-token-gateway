# TanStack Query 迁移验收

日期：2026-11-17。T01–T10 的 C 端迁移及本地技术验收完成，Query 精确锁定 5.107.1。功能范围、缓存策略和账号边界见 [SPEC.md](SPEC.md)，阶段历史见 [MIGRATION.md](MIGRATION.md) 和 [VALIDATION.md](VALIDATION.md)。实现位于独立的 codex/tanstack-query-* worktree，交付目标为 main；实际提交、远端一致性及同源检查保存在本地交付回执。

## 最终结果与证据版本

最终冻结源为 0a6b47cd 加 18 个依赖边界调整路径，代码暂存补丁 SHA256 为 `0fe6f2eec0289bd5a96dd99af6e0a09868c2f06222edc69a2107d6b28f1cb2ff`。该源由协调者串行完成最终四项检查，后续只有文档和 Git 集成；按完整源指纹等价复用结果，不重复全量测试。

| 检查 | 实际结果 |
| --- | --- |
| `bun run lint` | 架构、类型感知检查和格式检查通过，零错误、零警告 |
| `bun run typecheck` | 应用及 deploy 两个 TypeScript 配置通过 |
| `bun run build` | Next.js 生产构建通过 |
| `bun run test` | 454 文件、5209 单测通过；开发/生产各 12 个冒烟通过，共 24 个 |
| 覆盖率 | statements 86.36%（14397/16670），branches 82.44%（13533/16415），functions 87.24%（3877/4444），lines 88.79%（12803/14418） |
| 配置门禁 | vitest.config.ts 八个配置内覆盖率门禁通过；没有全仓 90% 的声明 |
| 运行时与源 | Bun/bunx 1.4.4，402 个真实 worker 采样均为固定 1.4.4；1789 个运行时/测试/配置输入零漂移 |
| 独立审查 | 各迁移切片及最后依赖边界均已独立复核，无未处置有效发现；最后复核执行零测试、零浏览器、零门禁 |

原始证据归档在仓库本地 `output/verification/tanstack-query-20261116/`，不提交日志、trace 或测试装置数据。`query-migration/final-bundle-integrated/` 包含四项日志、commands.json、coverage-summary.json、runtime-proof.json、source-manifest.json 和 source-drift.json。`query-migration/public-bundle-fix/` 保存 18 路径清单、函数逐字搬移审计、失败/通过字节数据和独立报告。旧失败与旧版本结果均保留。

## 性能结果

基线为没有 Query 的 main ae913f4c，第一轮迁移对照为 0a6b47cd；各运行 60 个冻结生产探针，八个观测场景各 20 次。环境为相同 Chromium 156、Darwin arm64、1440×1000、生产模式、本地未限速网络和相同发布 fixture。p95 取 20 次中的第 19 个排序值。容差在基线后固定为 max(50ms, 对应基线分位数的20%, 基线最大最小差)，未使用迁移后的波动放宽门禁。

| 场景 | 基线 p50 / p95 ms | 0a6b47cd p50 / p95 ms |
| --- | --- | --- |
| 首页冷载 | 152.2 / 247.6 | 139.0 / 235.3 |
| 首页回访 | 133.2 / 153.0 | 132.7 / 136.0 |
| 模型页冷载 | 140.3 / 157.1 | 128.3 / 136.3 |
| 模型页回访 | 118.8 / 139.5 | 118.1 / 125.0 |
| 钱包冷载 | 147.7 / 187.0 | 147.3 / 154.5 |
| 钱包回访 | 75.1 / 377.2 | 356.7 / 858.7 |
| 每250ms切换金额 | 997.9 / 1015.1 | 780.1 / 807.5 |
| 浏览器快速切换金额 | 656.5 / 667.6 | 463.3 / 467.5 |

所有时延均在预先固定的容差内，但钱包回访明显变慢，不能宣称所有场景加速。其基线最大最小差为 797.2ms，原始离群值没有删除；该本地噪声范围不能解释原因，也不能当作生产性能保证。

第一轮首页/模型页脚本新增 25725/25974 字节，超过原 +20480 字节预算，因此没有直接放行。最终修复将余额/用量失效从读 hook 拆至 cache 公共入口，并使根布局直接引用原 continuation Provider，避免统一入口带入四套试用界面；四个缓存函数签名/函数体逐字相同，HTTP、支付、权限与 Provider 行为不变。

| 冷载 settled scriptTransferBytes | 原 main | 首轮失败 | 最终依赖调整 | 较 main |
| --- | --- | --- | --- | --- |
| 首页 | 503849 | 529574 | 336755 | -167094 |
| 模型页 | 533441 | 559415 | 388914 | -144527 |

最终只复测同一冻结探针的两个公开场景，各 1 份；静态脚本预算通过，没有重跑 60 份时延。最终字节结果与前一版 20 次时延分开报告，不能据单样本生成最终版分位数。三份探针哈希、700ms观察窗口、阈值不变，没有人为延迟加载。历史“首批280KiB”与此 settled 指标口径不同，不声称前者已验。原比较在 `query-performance/comparison.json`，最终原样本在 `query-performance/bundle-check-final/`。

第一轮真实 Stripe 观测：空金额冷载及回访 quote/pay/list 均为0，info各1；250ms序列 quote为3，rapid序列为2。rapid实际三次点击跨越200ms，不能写成同一窗口一次请求；精确 t0/80/160→t200 仅末值的语义由真实 Query 假时钟回归验证。所有性能样本 pay 均为0。

## A01–A25 验收映射

下列为已经执行的本地契约/组件验收，实际全源用例包含于最终5209例。相关开发/生产业务浏览器证据按切片保留，没有为最后纯依赖搬移重复全套浏览器。

| ID | 主要证据与结论 |
| --- | --- |
| A01 | wallet-query、query-scope：同键合并、多个消费者与最后观察者取消通过 |
| A02 | account-query-provider、query-ssr、layout-query-provider、catalog-ssr-gc：真实SSR时间/身份、旧种子不复活、独立请求通过 |
| A03 | query-scope、account-query-provider、generation-scope、auth-isolation：owner/issuer/epoch及迟到隔离通过 |
| A04 | payment-command-lifetime-query、auth-mutation-race：旧写回调不能操作新作用域通过 |
| A05 | console Route Handler、support query-flow与ledger-query：owner、issuer、鉴权及账本拒绝通过 |
| A06 | preview-query-transport与真实Handler：POST Origin门禁、合法转发和GET来源规则通过 |
| A07 | query-read、analytics-query、support-query：失败解包、坏DTO、局部trend失败与嵌套权限优先级通过 |
| A08 | topup-preview、capability-preview-query及支付浏览器：渠道读取/错误独立通过 |
| A09 | query-read、preview-query-transport、取消回归：fetch/响应读取、鉴权后取消和迟到抑制通过；未做真实生产代理传播实验 |
| A10 | query-read及业务请求计数：有界重试、429预算、取消静默与CMS不叠加通过 |
| A11 | wallet-query-recovery、console-query-reject-recovery、support-query-lifecycle：拒绝撤销DTO/停止自动读取、普通失败保留获授权数据通过 |
| A12 | preview-invalid-amount、topup-preview及topup-input：空/非法金额无请求和无限Spinner、统一加载组件通过 |
| A13 | topup-preview-interaction：200ms尾沿节流、末值、归一金额去重及窗口清理通过 |
| A14 | capability-preview-query、preview-preparation：新金额立即失效旧报价、能力重读与渠道参数隔离通过 |
| A15 | payment-command-query、payment-command-lifetime-query及Stripe浏览器：同步锁、无自动支付重放、窗口关闭/原作用域守卫通过 |
| A16 | payment-order-recovery、history-recovery、request-recovery：原intent/key/参数、查询恢复不再执行通过 |
| A17 | order-query、orders-history-query：唯一有效周期、退避/隐藏/120s/终态/拒绝及受控一次刷新通过 |
| A18 | 冻结生产性能及public-route-bundle：时延按原容差评估、最终公开JS预算通过；版本与度量限制见上文 |
| A19 | keys-query、history-query、use-catalog-pages、load-catalog-page：分页去重、cursor/schema、失败重试及参数边界通过 |
| A20 | keys-query：真实创建secret不入Query/Mutation、水合/错误缓存，局部展示释放通过 |
| A21 | support附件、showcase-preparation、history-media-resource及query-lifecycle：二进制留外部、取消/URL/监听释放通过 |
| A22 | wallet-confirmation-query、generation-confirmation、generation-scope：确认后先取消旧读再精准失效，inactive不强读、其他作用域不受影响通过 |
| A23 | 全消费者盘点及架构检查：原14读、auth配置、公共JSON、私有历史均收口；旧读Action/JSON manager/丢弃式wallet读取退出 |
| A24 | 最终四日志、源指纹、覆盖率、切片两模式记录及独立审查齐全；失败和未运行边界明确保留 |
| A25 | announcement-bar、use-integration-examples、showcase-query/validation：发布时钟、选择身份、manifest/hash/文件守卫通过 |

T08c浏览器原开发37例中35通过、2例旧wallet等待失败，改为实际终态与零discard断言后只补跑这2例通过；生产选4条关键代表通过，没有宣称同一次37例全绿。auth配置最终开发/生产各43例通过；其余切片原专项见VALIDATION。多轮重叠用例不累计为新增覆盖数。

## 边界与未执行项

Query统一可缓存JSON远端状态；认证控制器、支付/AI执行意图、AI SDK流式、导出/上传/二进制和预览退出命令保留各自业务生命周期。媒体Blob和secret不入缓存，私有Query不持久化；退出/切号清旧作用域、静默续期保留同账号缓存。旧useConsoleResource、history JSON资源器和旧读Action已退出，无双轨调度。

SSR以真实Node请求/实际领域hook验证4个残余GC timer红→0，并以DOM用例验证浏览器有限TTL；没有执行Chromium堆压力实验。已测本地生产构建和受控Core/CMS fixture，不包含真实付款、线上故障注入、生产部署、真实代理取消传播或Core钱包/NOW/CMS全链路调用总数；不从BFF数量推算上游数量，不承诺基础设施SLA。以上为验证边界，不以mock作为产品数据或把未执行项记作通过。
