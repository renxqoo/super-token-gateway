# TanStack Query 测试与验收

日期：2026-11-16。规格：[SPEC.md](SPEC.md)。任务状态：[MIGRATION.md](MIGRATION.md)。

本文件区分“现有行为基线”“方案审查”和“迁移后的运行时验收”。T01–T10本地技术验收已完成，最终版本、A01–A25证据映射和未执行的外部环境检查见[ACCEPTANCE.md](ACCEPTANCE.md)；下文按阶段保留原失败与历史结果，不以旧结果替代最终源。

## 最终版本验收（2026-11-17）

最终冻结源为0a6b47cd加18路径依赖边界调整，暂存补丁SHA256为0fe6f2eec0289bd5a96dd99af6e0a09868c2f06222edc69a2107d6b28f1cb2ff。根串行执行lint/typecheck/build/test全部退出0；454文件5209单测、开发/生产各12smoke通过。实际覆盖率为statements 86.36%（14397/16670）、branches 82.44%（13533/16415）、functions 87.24%（3877/4444）、lines 88.79%（12803/14418）；八个配置内门禁通过，不宣称全仓90%。Bun/bunx及402个实际worker采样均1.4.4，1789输入零漂移。final-bundle-integrated保存四日志、coverage-summary、commands、runtime-proof、source-manifest和source-drift。

性能分版本解释：ae913f4c基线与0a6b47cd各60份原样本，八场景各20次，按冻结基线容差判断；原公开JS失败保留在query-performance/comparison.json。最终依赖调整仅同探针两个公开场景各1份，脚本336755/388914字节，较原main少167094/144527字节，通过原+20480预算；不从单次复测生成最终版本p50/p95，不将原60份标成新版本。原wallet-return中位数75.1→356.7ms、p95 377.2→858.7ms虽处于基线最大最小差797.2ms的既定容差，不能宣称回访加速。

真实浏览器rapid三次点击跨度超过200ms，Stripe quote实际2次；250ms序列3次，分别符合两个/三个节流窗口，不能写成均一次。精确t0/80/160时间轴单次末值由真实Query单测验证。全部性能样本pay为0；Core钱包/NOW/CMS总调用及生产代理取消传播未在真实环境观测，不由BFF数量推算。真实付款、生产故障注入和Chromium堆压力实验未执行。

最终独立只读审查无有效发现，没有重复全套测试或浏览器。原始证据归档于仓库本地output/verification/tanstack-query-20261116，汇总与A01–A25映射见ACCEPTANCE。提交后与main集成时比较完整输入指纹，以同源证据复用代替无变化重跑。

## 测试策略

保留业务规则、外部副作用、权限和时序的独立预期，改写绑定旧Action注入、合并渠道请求、私有resource快照的装配断言。按风险选择最小充分层级：纯校验/重试判定单测，节流/身份/展示使用真实Query与公开hook/页面组件，认证和Origin走真实Route Handler调用链，关键用户路径走既有Playwright装置。fixture只替代Core/CMS/外部支付，不替代本次要验证的Query、DTO校验、鉴权或业务控制器。

不为Query库默认值编写一套重复单测，不测试私有函数调用顺序，不照抄options对象，不凑用例/覆盖率。底层HTTP/支付请求次数在去重和不得重复收费的契约下有意义；仅mock一个函数再断言其回值没有保障。假时钟与deferred响应控制竞态；每例清理QueryClient、定时器、订阅、全局网络/焦点状态与媒体资源。

## 需求到验收矩阵

下表每项是一组独立风险场景，不强制一行对应一个test；相邻同规则可参数化，避免一个超大测试掩盖失败原因。本表定义验收目标，最终实际状态与限制见ACCEPTANCE；后文历史阶段中的“待验”只描述当时版本。

| ID | 前置、动作与独立期望 | 最小入口及能发现的错误 | 实施任务 |
| --- | --- | --- | --- |
| A01 | 同账号两个真实消费者同时读同键，10个订阅只发1次BFF；不同参数独立；取消一个不损害仍订阅者 | Query+业务hook组件、统计HTTP边界；发现重复client/键不稳定/误取消 | T02 |
| A02 | SSR携带真实时间与owner；首次身份bootstrap新鲜种入零重复读、过期才刷新；明确身份边界后忽略所有初始payload并经BFF再验证，包括新组件首次收到的同账号旧payload；A/B并发SSR隔离 | RSC装配/水合集成+生产SSR浏览器；发现服务端单例、伪新鲜、仅WeakMap见过才拒绝的旧水合复活 | T01、T02、T09 |
| A03 | A→B→A、同ID不同issuer、退出后同账号重登；同步清旧cache、epoch隔离，迟到读不显示；client在Provider内稳定、静默续期不清cache，两个Provider独立 | 真实账号作用域与消费者+auth-isolation E2E；发现身份/epoch缺失、旧Observer或错误生命周期 | T01、T02、T08 |
| A04 | 恢复、切号与写响应交错；发送前取消不写、发送后未知按原意图处理；旧成功不刷新B/导航/通知 | 认证/命令控制器组件+deferred；发现仅取消读取而遗漏写回调 | T01、T06 |
| A05 | 每个BFF缺owner/畸形owner拒绝；issuer缺失仅当认证也无issuer可接受；owner不等不调用业务；admin由Core授权；ledger仍forbidden | Route Handler契约+真实auth/service边界、替代上游；发现owner缺省绕过、账本伪实现 | T01–T03、T07 |
| A06 | preview POST合法Origin转发；缺/非法Origin拒绝且零Core业务调用；普通GET缺Origin按只读规则、有非法Origin拒绝 | 实际Handler+服务transport；发现来源被合成/剥离、只测helper没装配 | T04 |
| A07 | 顶层ok:false进入error；坏JSON/DTO不能入缓存；analytics trend临时失败保留totals/items，但trend forbidden按既有service拒绝整个analytics；嵌套身份错误仍恢复认证 | transport/业务hook与页面；发现resolved失败误判成功、递归抛临时局部失败或弱化拒绝边界 | T01、T03、T07 |
| A08 | Stripe成功、NOW invalid_amount/慢读/失败时Stripe可用；选中渠道仍反馈其错误；共同网络失败只反馈一次 | 真实预览页面+单渠道HTTP替身；发现串行依赖或错误聚合误伤 | T04 |
| A09 | 用户取消、切号、卸载分别触发fetch/响应读取signal；迟到结果忽略；超时分类timeout，取消静默不重试；鉴权后取消不再发业务读取 | 控制Request.signal的Handler集成、组件；生产代理传播另验 | T01、T02 |
| A10 | 临时读故障最多额外1次且在预算内；429有有效Retry-After且预算够时仅等待后额外1次，缺值/超预算转人工；协议/权限/业务/取消不重试；CMS内层重试不乘法放大 | 真实transport/Query+假时钟、统计HTTP尝试；不是断言retry配置常量 | T01、T02 |
| A11 | 已缓存后401/session-changed停用私有缓存；资源403/404只隐藏本资源并停自动读；网络失败保留真实旧数据；origin_denied保留会话/intent/其他缓存；显式恢复成功 | 真实页面、权限数据与focus/reconnect交错；发现Query error仍露旧data/全局误logout | T02、T03、T05、T07 |
| A12 | 初始空值、清空、非法/中间金额零预览请求且无Spinner；有效首次读取出现现有Spinner/aria-label；离线暂停无无限loading | 页面交互+RTL/窄屏关键E2E；发现直接用isPending驱动loading | T04 |
| A13 | t0=10、t80=20、t160=50，t199零请求、t200仅50；t240=100→t440发送；相同规范值不重复；新输入立即禁旧报价；卸载/清空/暂停/切号丢待提交值 | 假时钟真实预览hook/组件，独立时间轴；发现防抖冒充节流、leading请求、旧报价可付 | T04、T06 |
| A14 | 金额一轮各渠道最多1次BFF；持续输入每窗口末值而非累计队列；切network只读NOW；能力刷新/同金额回访必须新报价；旧响应不能覆盖/启用支付 | 单渠道HTTP边界+deferred+少量E2E；不要求取消前Core零重叠 | T04 |
| A15 | Stripe连续点击、超时、断网后重连、卸载重建/焦点返回均不再次自动pay；预开标签失败/关闭不迟到导航；错误后显式新尝试按原规则 | 支付页面/装配+实际写Action边界替身、生产/开发支付E2E；发现离线mutation恢复/错误scope队列 | T06 |
| A16 | NOW未知恢复请求复用原key/金额/network/feeMode，旧intent缺feeMode仍省略；改草稿不覆盖原意图；AI恢复只查原请求不重复生成 | 支付/执行控制器与存储公开接口、E2E；发现泛用Mutation替代业务恢复 | T06、T08 |
| A17 | 可见pending周期每次不重叠；同资源消费者交错挂载仍只有一次有效周期读取；5s失败退避到30s；隐藏暂停；终态停周期、拒绝停全部自动读；120s后NOW不再周期/焦点读取，人工有效且既有expiresAt到期只刷新1次不重启；历史focus/恢复可见只读1次且不重启周期；重连不额外调度；卸载无任务 | 真实订单Query hook/页面+假时钟/visibility，关键E2E | T05 |
| A18 | 同构建/数据/网络下记录冷/热首屏、LCP/交互/TTFB、请求p50/p95、BFF与Core次数、JS字节；公开依赖不引console/Recharts；关键路径无新增瀑布，符合现有预算 | 生产资源报告+import graph+真实浏览器；发现“缓存快”掩盖首屏/请求放大 | T01、T09、T10 |
| A19 | 重叠页按稳定顺序去重；失败保留当前页/cursor且可重试；循环cursor、错page、坏价格拒绝；scope/locale/filter切换取消旧页；目录15s含模块下载 | 真实parser+infinite hook/UI、目录/历史E2E；发现直接搬分页而丢契约 | T03、T07–T09 |
| A20 | 真secret经创建路径只进局部一次性展示；检查实际Query/Mutation缓存、水合与错误快照均不含secret；关闭/切号清空 | keys页面+真实命令处理、受控服务返回secret；发现仅gcTime=0仍瞬时泄露 | T03 |
| A21 | 媒体/附件URL、Blob、observer/listener在关闭/卸载/切scope按既有规则释放；缓存不持有二进制；取消不制造错误通知 | 资源公开接口/组件、必要浏览器；发现Query接管媒体后泄漏 | T07、T08、T10 |
| A22 | 每种成功写只使表定资源失效并更新相关活跃消费者，inactive不强读；写前无缓存的在途读不能遮蔽确认后的新数据；余额只在Core确认后变更；未知/失败不重放；成功写后刷新失败提示刷新错误而非再次提交 | 两个相关消费者+无关消费者，观察HTTP/页面；发现全局invalidate、旧读吞掉失效、乐观假余额、误判写失败 | T03、T06–T08 |
| A23 | 14读映射及真实调用方齐全；移除旧read Action/manager无遗留导入；每资源仅1调度；仅SSR/流式/上传/二进制等明确例外保留直接通道 | 静态消费者审计+架构检查+行为集成，不能仅rg常量 | T10 |
| A24 | 最终同版本四门禁、相关两模式E2E、性能报告、独立审查均有证据；失败/未运行明确列出，测试门禁未弱化 | package真实入口、报告/版本核对 | T10 |
| A25 | 公告到endsAt立即消失，即使刷新挂起/失败；nextChangeAt激活/有界补读、后台恢复、切语言迟到隔离；接入示例校验model/binding/scenario/recipe，manifest版本/hash/digest或Files失败不提交草稿 | 公告/集成/创作真实组件与parser+假时钟/受控响应，复用既有E2E；发现普通缓存吞掉发布时钟/身份守卫 | T08、T09 |

## 既有测试迁移映射

表内billing简写为`src/modules/console/billing`；auth、console、models、playground、announcements简写相对于`src/modules/`；以src/、scripts/、e2e/开头的路径从仓库根解析。花括号表示同目录多个既有文件。实施先读完整文件及真实调用者，不能只按名称裁决。本表没有授权删除有效测试；重构装配时记录每个被替换用例的新覆盖位置，无独立替代则保留。

| 现有文件/组 | 裁决及保留的独立保障 | 目标验收 |
| --- | --- | --- |
| `billing/__test__/topup-preview.test.tsx` | 保留空金额、清空迟到、USD10 Stripe不受NOW限制、未知费用、同金额回访新报价、网络独立、feeMode；改Action/双渠道装配 | A08、A12、A14、A16 |
| `billing/__test__/topup-preview-interaction.test.tsx` | 改写400ms防抖与合并providers计数；保留不积压中间值、卸载/支付暂停/能力变化丢旧结果，按200ms新时间轴验证 | A13、A14 |
| `billing/__test__/payment-permission-{reads,capabilities}.test.tsx`、`payment-initial-denial` | 保留拒绝不复活、停止自动读、显式恢复、普通故障保留允许数据；更换Query装配 | A05、A11 |
| `billing/__test__/{payment-order-monitor,stripe-order-monitor}.test.ts` | 保留业务轮询规则；改为公开Query hook/页面，删除绑定旧monitor私有状态的断言 | A17 |
| `billing/__test__/{stripe-topup,payment-pages,payment-order-recovery,payment-new-tab,payment-rsc-creation,payment-selection-flow}.test.tsx` | 保留锁、未知/attempted、原intent、同账号重挂载、焦点、不重复收费及窗口清理 | A04、A15、A16 |
| `src/app/[locale]/console/__test__/billing-action-refresh.test.tsx` | 保留RSC重装配不丢执行状态/不迟到导航，改读Action注入而非删除整个测试 | A02、A04、A15 |
| `auth/store/__test__/{create-auth-controller,auth-mutation-race,auth-visibility-recovery}.test.ts` | 保留restore/login/logout交错、同ID不同issuer、跨标签、StrictMode、已发/排队登录取消；补Query作用域消费者 | A03、A04 |
| `console/service/__test__/console-request.server.test.ts`、auth `next-auth-adapters.server` | 保留上游协议/认证；补取消分类、鉴权后取消与BFF owner/Origin真实装配 | A05–A07、A09、A10 |
| `playground/__test__/{history-resource,history-client,request-recovery}.test.ts` | 保留顺序/cursor/失败重试/scope/取消、同源历史、恢复不再生成；resource快照断言改公开hook/UI | A03、A16、A19 |
| `models/catalog/__test__/load-catalog-page.test.ts`、published `published-model-navigation-race` | 保留分页响应、价格边界、语言/筛选、signal与导航竞争；不mock掉parser | A09、A19 |
| `announcements/__test__/announcement-bar.test.tsx`、`e2e/announcements.spec.ts` | 保留未来激活、响应跨边界、到期即时移除、失败/后台恢复、卸载/切页迟到隔离 | A25 |
| `models/integration/__test__/use-integration-examples.test.tsx`、`model-integration-browser.test.tsx` | 保留初始免读取、换选择藏旧代码、响应身份、期限和人工重试、返回初始代码 | A19、A25 |
| `playground/__test__/showcase-preparation.test.tsx`、`image-to-video-lock.test.tsx` | 保留参考文件并发/顺序、hash失败不部分提交、解码取消关闭迟到bitmap、未决付费任务锁 | A16、A21、A25 |
| `scripts/__test__/{public-route-bundle,auth-entry-bundles,get-import-boundary-failure}.test.ts` | 保留公开包/server-only/公共入口/环约束；扩展根query装配不可引业务定义 | A18、A23 |
| `e2e/{topup-preview,topup-input,stripe-checkout,stripe-payments,payments}.spec.ts` | 保留用户金额/渠道/支付行为；topup-preview首例250ms切换总1次与尾沿节流冲突，改符合SPEC时间轴和渠道独立断言 | A08、A12–A16 |
| `e2e/{auth-isolation,console-recovery,console-support,catalog-loading,ssr,creation-center,playground-media}.spec.ts` | 复用实际账号/权限、工单、目录、SSR、历史恢复入口；按影响筛选，补确缺场景而非重复全套 | A02、A03、A11、A19、A21 |

## 实施验证入口与门禁

使用 Bun 1.4.4，实际脚本以执行时package为准。先单元/组件/Handler定向，再全量门禁与必要E2E。定向单测示例为 `bunx --bun vitest run src/modules/console/billing/__test__/topup-preview.test.tsx`；新增用例放同目录 `__test__/`，共享测试辅助用公共 testing 入口，不跨模块私用fixture。

| 阶段 | 命令/入口与通过条件 |
| --- | --- |
| 每个切片 | 本表关联单测/组件/Handler全部通过，留实际数量；已知bug记录因症状红→绿证据 |
| 代码里程碑/最终 | `bun run lint`、`bun run typecheck`、`bun run build`、`bun run test`，同一最终功能版本串行执行 |
| 支付生产专项 | `bun run test:e2e e2e/topup-preview.spec.ts e2e/topup-input.spec.ts e2e/stripe-checkout.spec.ts e2e/stripe-payments.spec.ts e2e/payments.spec.ts --workers=1` |
| 支付开发专项 | 同上命令前设 `ONEASTER_E2E_MODE=development`；缺省是production，不能只跑一次后称双模式通过 |
| 其他受影响路径 | 通过 `bun run test:e2e` 筛选本表最后一组实际文件；认证/目录/历史在两模式分别验，保留失败归因 |
| 性能 | 固定fixture与生产构建，T01先采基线/噪声并固定比较口径，T10复测；不得用dev/HMR或不同媒体数据比较 |
| 最终审查 | 全新只读代理核对本规格、当前diff、测试映射与日志；修复后全新复查受影响行为 |

`test` 是全量Vitest覆盖率加 `test:smoke`；smoke只覆盖其配置的开发/生产pilot路径，不代表所有支付/认证专项。`vitest.config.ts` 当前为局部路径门禁，不存在统一全仓90%要求；实施报告分别给全仓实际statements/branches/functions/lines和配置匹配门禁。迁移旧resource须同步等效匹配，不得缩小收集或门禁躲失败。

## 方案阶段证据

### 现有行为基线

在独立文档worktree，基准HEAD `1bbd5b86`；Bun 1.4.4、Vitest 5.0.5。只运行已有测试，无新增测试或运行时代码。执行：

```sh
bunx --bun vitest run \
  src/modules/auth/store/__test__/auth-mutation-race.test.ts \
  src/modules/auth/service/__test__/next-auth-adapters.server.test.ts \
  src/modules/console/service/__test__/console-request.server.test.ts \
  src/modules/console/billing/__test__/topup-preview.test.tsx \
  src/modules/console/billing/__test__/topup-preview-interaction.test.tsx \
  src/modules/console/billing/__test__/payment-permission-reads.test.tsx \
  src/modules/console/billing/__test__/payment-permission-capabilities.test.tsx \
  src/modules/console/billing/__test__/payment-order-monitor.test.ts \
  src/modules/console/billing/__test__/stripe-order-monitor.test.ts \
  src/modules/console/billing/__test__/payment-order-recovery.test.tsx \
  src/modules/console/billing/__test__/payment-new-tab.test.tsx \
  src/modules/playground/__test__/history-resource.test.ts \
  src/modules/models/catalog/__test__/load-catalog-page.test.ts \
  scripts/__test__/public-route-bundle.test.ts \
  scripts/__test__/auth-entry-bundles.test.ts
```

实际使用已缓存的1.4.4绝对路径执行 `bun x --bun vitest run`，未下载依赖。结果：**15文件、184用例通过**，退出0，1.52s。未采集覆盖率；此结果证明部分旧行为基线可运行，不证明目标Query实现或节流已验收。

补充客户端通道审计后，针对新增纳入的发布时钟、集成身份、manifest/模型锁基线执行：

```sh
bunx --bun vitest run \
  src/modules/announcements/__test__/announcement-bar.test.tsx \
  src/modules/models/integration/__test__/use-integration-examples.test.tsx \
  src/modules/playground/__test__/showcase-preparation.test.tsx \
  src/modules/playground/__test__/image-to-video-lock.test.tsx
```

同一Bun版本，结果：**4文件、27用例通过**，退出0，804ms。两组无重复文件，合计**19文件、211用例通过**；未采集覆盖率。额外测试由新识别的迁移风险触发，不重复运行已通过且未受影响的组。

历史 [Stripe验证记录](../../features/stripe/UNIFIED-TOPUP-VALIDATION.md) 记载开发支付在登录恢复前置阻塞；后续生产和通用smoke结果不能代替该专项。本轮未重跑浏览器，不能据历史断言当前仍阻塞或已经恢复。

### 方案验收状态

| 项目 | 状态与证据 |
| --- | --- |
| 仓库/14读8写/权限/恢复审计 | 完成，两名全新只读代理分别审计契约和测试映射，协调者核对关键源码 |
| 需求到验收到任务覆盖 | 通过；16项需求、25组验收、10个实施任务，引用完整 |
| 相对链接/源码入口/任务DAG | 通过；11个本地链接存在，14读8写与实际Action一致，任务依赖无环；独立复核也核对全客户端fetch清单 |
| 独立完整规格审查 | 首次3个P2与1条边界建议已修订；另一全新只读代理复核通过，未发现阻碍实施的具体缺口 |
| 文档格式 | oxfmt现有配置排除docs；直接检查退出2“无目标”，不是格式通过。按引用/Markdown结构/差异空白检查核对，不改配置绕过 |
| `git diff --check` / 范围核对 | 已有差异检查通过；提交前再核对暂存三份文档，Git集成记录以实际提交为准 |
| 产品迁移T01–T10 / A01–A25 | 未执行，不属于本轮代码范围 |
| 四项完整门禁 | 未执行，本轮仅文档；按AGENTS无需为纯文档运行 |
| 浏览器、性能、覆盖率、生产代理/真实付款 | 未执行，不声明通过；真实付款/部署未授权 |

方案通过的标准：边界/新BFF/异常/身份/持久化责任完整；R01–R16均有独立期望和任务；任务依赖无环，已确认旧行为有覆盖去向；独立审查重要发现已处置；引用/范围无误。该标准只允许将“方案”记为可实施，不允许将“迁移”记为完成。

### 独立审查与处置

首次`/root/query_spec_review`使用全新上下文只读审查，提出三项P2：429重试规则与A10不一致、全客户端读取尚未逐项归属、120s后历史单次回访读取不明确；另建议保持analytics trend forbidden的整个资源拒绝边界。协调者核实源码后同步修订SPEC、任务和验收，未改产品行为。

`/root/query_spec_verify`为另一全新上下文只读代理，读取修订版及相关实际源码/测试，确认四项均闭合；账号/SSR/水合、Origin、secret、支付恢复、节流与能力变化无阻碍实施的具体发现。两个审查者均未执行测试、网络、真实支付或写文件；211例是协调者实际执行的现有基线，不是审查者代跑或目标Query验收。

方案阶段结论：可进入后续实施，该阶段仅提交三份文档至`744f976d`；旧基线与审查不代替下面实施证据。原25个在途文件保留，方案临时worktree及依赖链接已清理。

## 实施阶段证据

基准`744f976d`，Bun1.4.4。实施与生产基线分别使用独立worktree和node_modules/构建输出。当前T01执行中，新增证据在任务核验后记录；完整门禁、定向两模式E2E、性能对照及最终独立审查尚未执行。

T01明确了SSR安全取舍：服务端没有可信的客户端identityRevision，不能用payload对象“见过/没见过”推断会话归属。已同步SPEC/A02，首次bootstrap可种入，任何明确身份边界后均从BFF再验证；该额外读取在性能对照单列，不降低账号隔离标准。

T01另已实际观察到两例scope消费者红灯：同组件换client不会重建官方useQuery内部Observer，旧Observer仍可能访问旧client。目标改为稳定Provider级私有client、身份边界清cache并统一epoch实际键，保留官方useQuery；原迟到/切号数据隔离断言继续保护，不以自建Observer层规避问题。最终红绿结果待T01回报核验。

### T01初次实现与独立审查

初次实现者`/root/query_t01`已冻结代码；相关10文件241例、完整lint/typecheck、架构与diff检查通过。协调者实际重跑Query、auth桥/控制器、公开包/架构10文件241例通过（1.31s）。尚未运行build/全test/覆盖率，这些结果不是阶段完成证据。

全新只读`/root/query_t01_review`另跑4文件193例及架构检查通过，并经公开hook/错误消费探针确认：P1，keepPreviousData在clear+epoch后仍可把A数据作为B占位显示；P2，缺省业务message被改为内部kind，现有本地化错误helper会显示business。两项均在本迁移中闭合，T01保持待修复，不以原241例绿灯推进下游。

全新`/root/query_t01_fix1`已取得唯一源码写入权，先新增症状回归红灯，再修当前作用域占位边界和可选文案缺省语义；其结果与新只读复核待记录。

F1结果：占位8例和缺省文案/真实AuthErrorMessage在修复前因目标症状失败；修后11文件253例、lint/typecheck通过。全新只读`/root/query_t01_verify`核对13个受审文件hash未变，严格PATH下10文件246例及restoring/unavailable/anonymous无数据手动refetch的3个内存检查通过；原P1/P2消除，无新增高置信发现。保留官方useQuery和同账号分页，函数/静态占位只接受当前可验证epoch，缺省message为空而真实业务message保留。

### T01严格运行时阶段门禁

协调者发现仅用Bun1.4.4绝对路径启动脚本，其内部`bun`仍可能解析成系统1.4.5。已在所有阶段命令前固定`PATH=/Users/wr/.bun/install/cache/@oven/bun-darwin-aarch64@1.4.4@@@1/bin:$PATH`，实测父子`bun run bun --version`均为1.4.4；以下使用严格环境重跑，之前未固定PATH的检查不作为本阶段最终证据。

| 检查 | 实际结果 |
| --- | --- |
| `bun run lint` | 退出0，架构、类型感知oxlint零错误/警告，1626格式目标通过 |
| `bun run typecheck` | 退出0，Next类型生成、主项目及deploy TS通过 |
| `bun run build` | 退出0，独立生产构建完成，不以E2E内部build替代 |
| `bun run test` | 退出0；386文件4576单测通过，开发12/生产12通用smoke通过，共24 |

实际覆盖率：statements85.45%（13296/15559）、branches81.38%（12266/15071）、functions85.40%（3522/4124）、lines87.85%（11806/13438）。当前配置匹配门禁通过，不代表全仓90%。Query新增职责的等效门禁在T10清理旧resource时纳入真实匹配。故障fixture刻意产生的CMS/i18n不可用日志与Next standalone/终端颜色环境提示保留，不是lint告警，不把它们描述成无控制台输出。

T01仅基础设施和固定基线已核验，余额/权限BFF与后续业务仍按T02–T10推进；阶段四门禁不代替最终集成版本复验或A01–A25全通过。

### 固定实施基线与性能口径

全新`/root/query_baseline`在独立detached `744f976d`建立并冻结三个可原样复跑的探针：`e2e/query-performance.spec.ts`、`e2e/support/query-performance.ts`、`scripts/query-performance-report.ts`。协调者已逐文件核对hash并集成，产品源码零修改。Bun1.4.4、Next16.4.2、Chromium156.0.8078.4、1440×1000，使用现有隔离fixture、真实仓库Hero媒体、20次/场景，最终60/60通过（4.1m）。主机为Darwin27 arm64，本地fixture不代表生产SLA。

| 场景 | ready p50 / p95 ms | 同观察窗口JS transfer p50 bytes |
| --- | --- | --- |
| home cold / return | 158.4 / 266.7；139.9 / 242.1 | 503224 / 0 |
| models cold / return | 153.1 / 173.9；136.1 / 156.9 | 532816 / 0 |
| wallet cold / return | 156.7 / 247.4；65.4 / 88.2 | 528002 / 0 |

250ms金额序列最终点击至真实报价可见p50/p95为409.9/412.3ms；80ms序列409.1/411.7ms；两序列Stripe quote均1、pay均0。目标尾沿节流与旧防抖不同，250ms序列可各窗口请求；不以总次数必须下降验收。浏览器计数与Stripe fixture counter分别报告，完整钱包/NOW/CMS Core次数不可观测。

查看迁移后数据前已冻结：公开JS同口径额外传输预算20480bytes；ready中位数容差为`max(50ms,baseline median×20%,baseline max-min)`，p95容差为`max(50ms,baseline p95×20%,baseline max-min)`，只使用baseline统计计算。20次nearest-rank p95为第19值；wallet return有846.5ms离群值，其容差795.5ms使小幅时延结论不确定，不丢样本或宣称微小提升。超出预算须独立复现和定位，不能看结果后改门禁。

700ms额外观察窗口JS、同源HTML声明脚本与initiatorType分列；均不冒充未找到现行断言的历史280KiB首批预算。原始60份样本、环境、冻结hash、汇总和日志保存在`output/query-performance/baseline/`及同级README/日志，最终交付前转存主工作区的本任务输出目录。

基线其他结果：生产相关业务25通过/2失败，加该次15项校准probe后共40通过/2失败；最终60样本是后续独立运行，不把通过数重复算为业务通过。两项失败为`stripe-payments.spec.ts`金额15.01后渠道内错误缺失、`topup-input.spec.ts`金额20.05后aria-invalid未置位，trace保存在`output/query-performance/existing-failures/`。T04按需求裁决并闭合，不能skip或把旧测试天然当契约。开发小范围登录/预览2/2通过，本轮未复现历史登录阻塞。基线公开包3文件153例通过，探针定向tsc/oxlint/oxfmt通过；无覆盖率或完整四门禁。

### 最新main校准基线b462f2f2

原main在途SSR/翻译优化提交后，两个实施分支安全合入该提交；协调者核对组合后的Query/auth/i18n6文件69例及typecheck通过。全新`/root/query_baseline_main`使用不含Query的detached b462f2f2、相同3探针hash/环境和原预算公式重新采集：60/60通过（3.6m）、production小范围2/2、development小范围2/2。旧76份证据及探针hash保持；输出`output/query-performance/main-b462f2f2/`与`MAIN-b462f2f2.md`。最终Query直接比较采用这组，744旧组只作历史，不将另一个任务优化归因本迁移。

| 场景 | ready p50 / p95 ms | JS transfer p50 bytes |
| --- | --- | --- |
| home cold / return | 146.7 / 252.4；129.8 / 142.1 | 503849 / 0 |
| models cold / return | 142.1 / 148.5；129.9 / 142.2 | 533441 / 0 |
| wallet cold / return | 145.9 / 191.9；68.7 / 344.0 | 528627 / 0 |

250ms序列最终点击至可见报价p50/p95=410.3/413.2ms；80ms序列409.0/412.0ms；每轮quote1、pay0、订单空。20KiB额外JS预算、原median/p95公式不变；wallet return异常样本仍保留。新原始summary给出各路径容差，最终只用新main该组计算，不将after方差当baseline容差。未跑此基线完整四门禁/覆盖率，不代表Query验收。

### T02与T09实现交接（尚待集成验收）

T02已冻结：严格Bun1.4.4 lint/typecheck/diff通过；59文件657例、完整unit392文件4626例通过。覆盖率statements85.59%（13500/15772）、branches81.50%（12447/15271）、functions85.64%（3573/4172）、lines88.00%（11986/13620），配置门禁通过；最终日志与coverage-summary在`output/query-migration/t02/`。四条取消/公共Provider卸载回归取得严格红绿证据。生产专项3/3；开发3例在login helper用户名输入前被重复reload阻塞，未进入wallet，不能称双模式通过。此处不以E2E内部build代替独立build/fulltest-smoke。

T09提交3a863110包含22文件：lint/typecheck/独立build通过；28文件219例中218过、1有效卸载0 timer断言等待T02共享cleanup。最终runtime开发目录/价格/RTL/公告22通过；生产22仅较早检查点，之后公告生命周期曾修订，最终生产需重跑。Core最后消费者取消回归有基线红灯和修后绿灯。integration浏览器配置/键盘场景未运行，集成后用现有model-detail-layout补齐。

T09的开发creation trace单例曾失败。新只读`/root/query_dev_compare`在无并发Vitest/源码写入下，对新main及最终T09各仅一次同命令：1通过（7.7s）/1通过（6.1s）。历史trace有19个Turbopack restart，安装运行时将其执行成reload，形成20文档GET（末次取消）与18个restoreAuthAction POST；两次新trace各仅1文档、1restore、0restart。触发restart的compiler/file-watcher原因缺证据，不能归因Query/Vitest或宣称已修；不增加等待/重试。两边皆有aside data-base-ui-inert hydration warning且通过，与历史失败不是同一现象。证据位于公共worktree`output/query-public/dev-compare/`，后续归档交付。

### 集成独立审查与修复中

`a3843dab`的T02独立只读审查7文件80例通过；额外隔离探针2例按症状失败，证明旧失败SSR跨会话与初始临时错误无法恢复。T09独立12文件124例中123过、1原卸载0timer断言失败；最小真实Query复现证实cancel/clear后fetch finally重挂300000ms GC，另有真实目录hook/parser复现合法分页重排误拒绝。分别交新修复代理，不弱化断言；本阶段未采集审查覆盖率或运行完整四门禁。

干净独立verify worktree在`a3843dab`严格Bun1.4.4下完成T02开发模式3/3：NOW详情/统一历史1例、匿名支付回访和Stripe同步锁/弹窗回访2例，均在原60s及零重试下通过。首条错误grep产生0收集已单独留档，不记为真实用例。日志/trace在`output/query-integration/`。历史reload归因仍有限，本次通过仅证明此固定版本实际行为；待修复后的集成门禁仍保留。

该快照后续完成公共生产22/22与integration生产/开发各4/4，总33/33。日志、14条trace、关键截图与SHA清单已归档 `output/query-migration/integration-a3843dab/`，完整命令见其中README。共有7条开发trace，无restart；runner第二plan清理了目录19例trace但完整log保留，未为补trace重跑。自有服务及14个端口已释放，9090前后相同。此次只读浏览器未跑全量门禁/覆盖率；后续源码修复仍需最终版本复验。

T02 F1的3文件26例先12失败/14通过（日志保留Vitest实际失败，首轮shell末cat退出0不能当通过），修后26/26、扩大9文件102/102，lint/typecheck/diff通过；实际路径在`output/query-migration/t02-fix2/`。新增真实换号回归同时检查旧请求取消、旧GC清零、新账号在途不被延后收尾破坏及卸载0timer。T09 F1合法重排回归先因error=true失败，修后8文件68例通过，原重复追加守卫保持；只改hook与测试，lint/typecheck通过。两者未单独跑build/fulltest/覆盖率/修后E2E，由集成版本统一完成。

### dd508849阶段门禁及第二次修复输入

协调者严格PATH固定Bun1.4.4，在冻结`dd508849`串行执行lint、typecheck、独立build、完整test，全部退出0。394文件4659单测；开发smoke 2+10、生产smoke 2+10，共24通过。实际覆盖statements85.50%（13495/15782）、branches81.43%（12466/15307）、functions85.62%（3579/4180）、lines87.93%（11985/13630），配置匹配门禁通过，非全仓90%声明。日志及coverage-summary在`output/query-migration/t02-t09-integrated/`；故障fixture的i18n不可用与既有Next环境提示保留。

全新修后独立代理实跑10文件135例通过，另隔离真实hook发现新consumer可重播已人工恢复的旧forbidden SSR，1例按症状失败，focus仍停读。该P2交T02 F2，先同步SPEC弱消费身份规则，不用非唯一timestamp当协议版本，不全局强留DTO。此前bootstrap、临时恢复、GC及目录重排均经该审查通过。

同一冻结版本的根development支付专项3/3失败，均在login helper到达业务页面之前，原60s零retry。log和3条trace位于`payment-dev.log`与`payment-dev/`；不能用此前独立worktree通过抹去，也不能声称双模式已验收。该命令退出并清理服务后才释放F2源码写权。新只读诊断仅分析原证据；未在原因未明时盲重跑生产/开发支付。T09独立冷worktree则只复验新目录修复的两模式公共22例，不含支付且不共享.next。

T02 F2只改account/query和wallet-query-recovery：旧拒绝重播正式回归先4失败/12通过，最终该文件17/17，扩大9文件104/104；严格lint/typecheck/diff通过。日志和冻结SHA在`output/query-migration/t02-fix3/`。除重复消费者/重挂载与外层clone，还验证新AuthResult即使同时间/较旧时间仍拒绝、人工恢复在途不被重播取消、恢复临时失败仍停自动读。未单独运行build/fulltest/覆盖率/E2E，等待集成复核。

### cc56bd90与T09切片核验

F2新独立只读复核无重要发现，6文件59/59加3条隔离真实hook/HTTP探针通过。后者验证跨Provider共用payload隔离、StrictMode bootstrap成功零HTTP、新拒绝撤销人工恢复且迟到响应不能复活。两受审源hash匹配F2冻结清单，Git状态不变。探针保留`/private/tmp/oneaster-f2-final-review-probe/`，未新增仓库测试/配置。

协调者在冻结`cc56bd90`严格四门禁全部退出0：394文件4666单测、开发/生产smoke各2+10。覆盖statements85.61%（13520/15792）、branches81.53%（12486/15313）、functions85.72%（3584/4181）、lines88.03%（12007/13639）；配置内门禁通过。日志与summary在`output/query-migration/t02-fix3/*-integrated.log`和`coverage-summary-integrated.json`。开发支付专项编译器重载尚未解决，此四门禁不代替其通过。

T09最终公共源固定`dd508849`完成两模式各22/22：catalog-loading6、views9、prices4、announcements3。原30s、expect10s、零retry无重跑，1942个tracked文件hash前后一致，独立服务/13个端口已清，9090未改。29份证据在`output/query-migration/t09-final-dd508849/`。runner只保留最终公告6条trace但完整44例log齐全；开发保留3条无restart，不能用来判定支付历史故障消除。配合此前integration两模式各4、修后135例审查、dd508四门禁及GC零timer，T09切片核验完成；cc56私有改动不改变该公共源码。

### 开发编译器内部trace（仍未验收）

全新只读审计精确解析dd508失败：三例login document GET 89/96/96、framework HMR restart 88/95/95，均针对`static/chunks/_1anvha4rlo79g._.js`；0 HTTP4xx/5xx，首次restart早于首次记录的restore POST。版本、物理目录/缓存历史和DEBUG在先前通过/失败环境同时不同，不能据此归因Query、Vitest或认证网络循环。18份审计与保全文件在`output/query-migration/development-failure-dd508849/`。

当前运行时代码cc56、仅doc变化HEAD05332de8的同主实施路径，保留29个warm cache文件、DEBUG unset，官方`NEXT_TURBOPACK_TRACING=turbo-tasks`单例诊断实际1失败，仍在login username 60s，0业务请求；未跑余2或修改断言。首个沙箱启动仅端口审计EPERM，未启动Next/浏览器，提权才是首个实际运行。binary110149792字节及ordinarytrace/log/browser/环境白名单已归档`output/query-migration/dev-internal-trace/`，Next写权已释放。精确89 documents/88 restarts；内部首订阅存在VersionedContentMap查找后NotFoundVersion再hmr_update的链，尚未证明具体失效输入或缓存因果。只对副本离线分析，不盲重跑；最终两模式开发支付闸门保持未完成。

同路径后续A/B/A只切官方`experimental.turbopackFileSystemCacheForDev`：原A为上述失败；B=false原单例11.2s通过，1 login doc、0restart，保全的原cache29文件SHA/mtime完全不变；恢复next.config原SHA后A2=true原60s再次失败，75 login docs（74x200/1unfinished）、74 framework restart、0HTTP4xx/5xx。没有第三轮或放宽测试，全部自有服务/端口退出。输出在`output/query-migration/dev-cache-control/`，原cache29文件完整保全，A2自然运行后cache47文件如实记录。该控制支持E2E环境禁用dev持久缓存的最小装置修复，不能推导native缓存具体缺陷已被修好。

官方同版本源补证：[Project HMR](https://raw.githubusercontent.com/vercel/next.js/v16.4.2/crates/next-api/src/project.rs)在content缺失时生成NotFoundVersion/Update::Missing；[VersionedContentMap](https://raw.githubusercontent.com/vercel/next.js/v16.4.2/crates/next-api/src/versioned_content_map.rs)的get/get_asset/raw_get允许返回空。它与trace链一致，不等于浏览器HTTP404或已证明某个watcher输入失效。后续配置修复仅使用本地已核实的既有E2E环境变量，保留普通开发和生产构建默认；仍待修后业务两模式及完整门禁，不能凭B单例将A24打勾。

### 装置修复后的T02验收

`91be655c`唯一配置修改已由协调者读取diff核验：仅E2E环境关dev持久缓存，serverActions16kb及其他配置不变。新执行代理严格Bun1.4.4：lint/typecheck/独立build/test全部0；394文件4666/4666、开发/生产smoke各12/12。覆盖S85.61%（13520/15792）、B81.53%（12486/15313）、F85.72%（3584/4181）、L88.03%（12007/13639），配置内门禁通过。已知native sandbox构建等待仅终止owned PID并保全143日志后，提权同命令通过，不计源码失败或业务通过。

原warm cache直接执行开发支付3/3（51.1s），原60s/零retry/断言未改，DEBUG及internal tracing unset；三trace0restart、0HTTP4xx/5xx、0console error。随后生产同3/3（25.9s）。没有使用人为清缓存：首轮开发47个cache文件SHA/mtime前后相同，正常build/fulltest/production之后live目录不存在单独记录。61份证据和hash在`output/query-migration/dev-cache-fix/`，既有截图/test-results恢复，owned进程及端口已清，9090未碰。保留既有颜色/standalone提示和故障fixture预期消息。至此T02开发装置闸门闭合；native上游具体持久化缺陷及普通开发此问题是否存在不作超出本实验的声明，T10仍验合成版本。

### T03初次实现与独立审查（待修P2）

作者初次四门禁：401文件4719单测，开发/生产smoke各12。覆盖S85.57%（13644/15943）、B81.47%（12739/15636）、F86.06%（3631/4219）、L88.02%（12117/13766），配置门禁通过。相应runtime冻结后未变；后续共同91be fixture配置已合入并lint/type通过，E2E装配变动单列。prod选择15原14通过/1失败；先dashboard读19914ms、注入me401 19945、click keys 19950、旧页401约19997，原导航场景前置未排除dashboard初读；只补真实121/123.45及aria-busy=false，不sleep或改next=/console/keys断言，目标1通过。

dev默认6worker共15的9通过/6timeout，trace全0restart且均进业务；冷login17.284s、beforeEach21.075导致总30s剩余不足。单worker只复验6失败保持原预算/零retry，5通过；expiry例整页合成HTML产生LNA及无restore POST，去除document fulfill改真实reload Response，POST仍保持原观测捕获以规避CDP body已取消不可取，单例7.4s通过，时区与Core/SSR精确expiry断言未弱化。新的POST/GET装配production复验和最终hash仍待作者交接，原失败trace/log均保留，不能声称修了产品会话问题。

独立只读8文件50例通过，51/51冻结hash一致；隔离真实Query+CoreKeysPage写命令probe4例中同key2过、不同活跃分页2失败，page1更新而page2只isInvalidated仍旧数据。A22相关活跃消费者刷新缺口交新repair，inactive零HTTP、精准owner/epoch及写成功刷新失败分反馈均须保留，未削弱原门禁。T04另首阶段399文件4717单测、24smoke，覆盖85.68/81.57/85.91/88.13仅作者早期检查点，最新完整验收未交接，不混同最终源。

### T03 F1修后独立核验

`527e637a`仅keys/query运行时与2个测试文件，正式10行为baseline7失败/3通过，修后全通过。只active不cancel的独立无旧cache场景仍失败，显式精准取消后的迟到结果不能吞写后新鲜度；同key当前刷新继续合并，inactive/其他owner和无关资源零额外读。lastpage测试按请求page返回匹配DTO，page2/page1各一次且最终page1与revoke exactlyonce保留，退役旧仅1读数量有A22依据。

修复者严格四门禁全过：402文件4729单测、开发/生产smoke各12；覆盖S85.58%（13647/15945）、B81.47%（12740/15636）、F86.06%（3631/4219）、L88.02%（12119/13768），配置门禁通过。密钥完整创建/secret/预算/撤销现有浏览器场景production/development各1，workers1、原30s/零retry，未改E2E或断言。初次T03装配修订后的生产expiry1也已1.4s通过，开发1为7.4s；15条业务路径分批证据完整，未虚构单次全过。原并发预算/合成HTML/CDP观测失败均保留。

全新独立F1复核14文件141和11真实probe全过，父运行时4探针2失败/2通过、active-only两探针1失败/1通过负对照确认；无重要P1/P2。1653个冻结输入与3文件SHA一致，HEAD/status不变。未在审查轮跑全门禁/覆盖率/E2E，作者检查不冒称审查者实跑。初次及F1全证据已归档`output/query-migration/t03-initial-9c0510f9/`和`t03-fix1-527e637a/`，独立probe在`t03-independent-probe/`，后续根集成版本仍需完整门禁。

协调者已在合成`c742cf9d`完成实际四门禁，全部退出0；与527e637a的差异仅3份根维护文档，代码/测试/配置完全相同。402文件4729/4729、开发smoke2+10/生产2+10；覆盖S85.58%（13647/15945）、B81.47%（12740/15636）、F86.06%（3631/4219）、L88.02%（12119/13768），原配置门禁通过。日志/summary在`output/query-migration/t03-integrated/`，既有故障fixture和Next环境提示保留，不计lint告警。独立F1额外6份probe/负对照已复制`t03-f1-independent-review/`。T03核验完成，后续全C端最终集成仍由T10承担。

### T08必须闭合的恢复proof缺口

共享接缝实现者额外只读probe使用真实AuthProvider/AuthAccountQueryProvider及ConsoleAuthBoundary等价恢复/卸载：首次restore network失败，后手动同owner成功，auth.status=authenticated/revision0但scope.enabled=false；1例按期望true实际false失败。该链保存在独立account-bridge worktree的`output/query-migration/command-rejection/auth-recovery-gap-probe.{tsx,log}`，不作为本次enabled/reject新增能力测试通过，也不擅改lib/auth。T08须以同链证明修后恢复，并补失败不解锁、旧epoch/旧账号proof无效、子树卸载后仍可恢复、silent成功无拒绝不清cache。最终A03/A11/A24待此闭合；目前阶段绿灯不代表全站所有恢复组合已验收。

阶段待核验交接：共享接缝F1 `ee76465b`四门禁407文件4778例、两模式各12smoke、覆盖S85.50/B81.44/F85.92/L87.93；T04 F2 `07b53a0e`四门禁403文件4738例、两模式各12smoke及各2 Stripe E2E、覆盖S85.73/B81.66/F85.99/L88.17。均为作者冻结版证据，独立复核与根集成尚未完成，不作为最终A24通过。main新增`ae913f4c`后最终需补该无Query版本60份基线，并保留旧数据和固定比较规则。

T04 F2独立复核正式61及7外置probe均过、1962冻结文件一致；两处合并冲突仅保留两切片public导出和SSR测试。根正在验证合成版本。共享F1独立165现有例绿、13外置11绿2红，layout阶段新receipt调用旧Observer错误参数，最后F2修复中；A11/A24不记该接缝通过。

T04根合成门禁：lint零警告、typecheck、独立生产build、完整test均0；411文件4801单测、两模式各12smoke，S85.61%/B81.50%/F86.23%/L88.06%，实际configured partitions通过。合并后8文件54定向例过，1671冻结输入无漂移；已复制作者初次/F1/F2及两轮独立probe证据。该支付切片的A08/A12–A14阶段核验完成，最终A24仍依赖后续任务与最终合成版本，不包含尚待修复的共享refresh layout边界或T08恢复桥。

main `ae913f4c`同步后的冻结合成版本四门禁均0：412文件4814单测、开发/生产smoke各12、S85.69%/B81.60%/F86.31%/L88.15%，配置内门禁通过，1680输入零变化。源码/日志/coverage见`output/query-migration/main-ae913f4c-integrated/`。此前冲突清理编码错误引起的架构语法失败单独保留；不以该失败计入业务红绿。新直接比较基线与最终业务验收仍待执行。

共享接口F2独立复验13原probe和17文件181例全绿，无有效发现；T04/main合成后的根四门禁417文件4867例、两模式各12smoke，S85.70%/B81.63%/F86.28%/L88.16%，配置内门禁通过，1686输入不变。合成时4处void适配后支付定向25例过；首轮未适配lint失败保留。共享原key/gate/lifecycle/await结果与命令资源拒绝阶段核验完成，T08 Provider恢复桥缺口尚未计入通过。

复合读取只读18探针原11红/7绿，实际证实普通network掩已知拒绝会继续交付旧DTO。根按现有analytics局部契约撤回其中trend404升级整体拒绝的1条过宽预期，其余10条为有效红灯；修复须另补trend404单独/混合与双重身份优先反例，不能用全局404规则损害合法局部可用性。原REPORT/probe/逐例观察保留，T10前置修复尚未验收。

T05初次e307四门禁415/4852+24smoke、两模式4业务路径通过，独立77+4probe发现hidden跨截止后130秒多1自动GET，F1待验。T07初次56eb四门禁417/4862+24smoke、两模式2业务路径通过，独立137+3probe发现origin_denied删原intent的[A,A,B]链，F1待验。旧expiresAt到期刷新仅1次不重启周期probe通过，按既有业务明确保留为A17例外，不弱化自动周期120秒截止。

f78复合读新独立39正式+2真实身份恢复probe通过，无有效发现；作者四门禁419/4906+24smoke、覆盖85.78/81.78/86.31/88.24，1999冻结输入一致，根合成四门禁待结束。T10全量仍未开始/未验收。

最新main ae913性能基线60/60生产样本完成（3.4m），冻结探针与152旧产物逐SHA一致。root独占窗口中其他owned测试/构建/源写已暂停；n20环境完全相同，原始值/最大850.7ms钱包返回样本全部保留，旧容差公式与20480字节新增公开JS预算不变。新数据`output/query-performance/main-ae913f4c/`供最终对照；未执行Query最终60份样本，不声称性能改善或280KiB首批预算达标。

复合读根合成源码与f78已审版本一致，实际四门禁419文件4906例、两模式各12smoke、S85.78%/B81.78%/F86.31%/L88.24%，配置内门禁通过，1689运行输入不变。此拒绝优先子项完成，原T10全依赖、工单/订单修后审查与最终全局验收仍未完成。

T07 F1 b306作者8回归/147定向、4870全单测、24smoke及两模式原主闭环各1过；新独立39例过、1712输入一致，无有效发现。根实际合成四门禁429文件4992例、两模式smoke各12、S86.26%/B82.29%/F87.06%/L88.69%，配置内门禁通过，1710运行输入不变。原intent来源拒绝、工单读取/SSR/精确失效/附件子项阶段核验完成；相关当前设计同代码提交，T08全站proof及最终T10仍待完成。

T05 F1原隐藏/晚tick缺陷正式6红4绿→10绿，独立95例绿，无新发现；根实际合成434文件5053例、两模式smoke各12、S86.16%/B82.21%/F87.04%/L88.60%，配置内门禁通过，1720运行输入不变。初次合成5个Promise事件签名lint诊断保留，纯void包装后4文件62例过并重跑完整门禁；A17及两BFF/SSR/分页子项阶段完成。最终组合付款写后刷新与全局认证proof仍由T06/T08/T10验收。

T08a作者3真症状红→绿、191定向、5009全单测、24smoke及两模式认证专项各4过；新独立90正式+8真实认证交错probe过，无发现，2023冻结输入一致。根实际合成四门禁437文件5070例、两模式各12smoke、S86.27%/B82.33%/F87.15%/L88.71%，配置内门禁通过，1723输入无漂移。A03/A11全站proof已阶段核验，覆盖失败后同owner手动成功与公开无ConsoleRecoveryProvider恢复；旧proof/null/quiet/注销与切号未削弱。T08b JSON/执行后刷新和最终A24尚待。

T06作者bfeefb43已有13真症状红/1绿、创建前取消2红、卸载数据失效4红/4绿，修后56文件591例通过；作者四门禁437文件5079例、24smoke、两模式支付各6（单worker、零retry、原预算）过。全新只读审查正式213+3真实Query/HTTP probe通过，无发现，1724作者输入一致。根合成实际四门禁440文件5096单测、两模式各12smoke；覆盖S86.29%（14255/16518）、B82.37%（13386/16251）、F87.16%（3837/4402）、L88.74%（12681/14290），配置内门禁通过，1761冻结输入零变化。A15/A16/A22支付命令子项完成；不包含真实付款、部署或最终T10。证据保存在t06-initial-bfeefb43及t06-integrated。

T08b最新c753作者441文件5111单测、24smoke、开发/生产原专项各3过，S86.36/B82.43/F87.18/L88.80，8配置分区通过，2040输入零漂移。新独立审查9文件74正式+5边界探针过，无有效发现；未冒称审查者跑完整门禁或E2E。根合成实际四门禁444文件5137例、两模式smoke各12；覆盖S86.39%（14315/16570）、B82.47%（13418/16269）、F87.20%（3850/4415）、L88.82%（12738/14340），配置内门禁通过，1768冻结输入无变化。根Provider装配、manifest新鲜读取/并发取消/验证后缓存、Files资源及video choice未决锁子项阶段完成。原context缺失、非法金额/URL、锁丢失红绿与orphan装置失败均保全；T08c和最终A24仍待。

运行时纠偏：T10a实际which/worker execPath证明，仅将Bun1.4.4安装bin置PATH首部不足以锁定bunx；该bin无bunx，旧package test:unit可能经用户全局bunx运行1.4.5。以上历史单测用例/coverage是实际结果，但未保存Vitest worker路径的“全程1.4.4”表述不能作为最终运行时证明。原Next/浏览器显式bun1.4.4和独立直接bun入口证据分别保留；不覆盖原日志或伪造旧worker版本。统一shim的bun/bunx均链接固定1.4.4，最终全源码四门禁以which、版本与真实worker execPath共同验收；T10a正在按此重跑，最终A24待闭合。

根真实Node SSR只读探针使用实际PublicQueryProvider/useCatalogPages，Bun1.4.4、两个独立请求各留一个300000ms原生GC timer；显式clear才归零，预期无请求后长计时引用的断言退出1。证据output/query-migration/ssr-gc-audit/probe.ts、red.log。有限领域gcTime覆盖原生SSR默认Infinity，不能以只改client default解决；按SPEC统一SSR/浏览器策略，在T08c与auth代码冻结后收口并独立复核。此为已复现的本迁移缓存生命周期缺口，未计通过。

T10a ecb7f92f固定bun/bunx/worker1.4.4全四门禁443文件5133单测、24smoke、两模式recovery各3过；全仓S86.36/B82.44/F87.18/L88.80。原组合group17文件实采S96.61/B95.46/F97.12/L99.20，L90/F90/B85不变、8门禁皆匹配通过。新独立101正式绿、架构/matcher通过，无有效发现；根接入整棵代码/tests/config与已审版本Git diff为空、根另7文件90绿。根未重跑该清理版本build/fulltest，不冒称根5133实跑；最终全源四门禁仍待。旧4例职责映射与同payload重挂/换owner共10例30断言保留，证据t10a-initial-ecb7f92f及t10a-independent。

auth F1 3624f513离线正式4红→绿，固定1.4.4四门禁443文件5117单测、24smoke、两模式各43认证专项过，S86.30/B82.35/F87.21/L88.74，配置门禁过，2044输入不变。新独立91正式+9真实探针过，无发现。根合成retirement后实际四门禁448文件5179单测、两模式smoke各12；S86.30%（14332/16607）、B82.37%（13436/16310）、F87.16%（3856/4424）、L88.74%（12749/14366），配置门禁通过，1775输入无漂移。bun/bunx均固定1.4.4、419个实际worker路径采样全部一致，生成next-env单列；root实际ownedRuntime0。此为当前根组合的完整实跑，不包含尚待集成history/SSR策略；最终A24仍待其全源一轮验收。

最终全源冻结（含history最后receipt差异与SSR策略）由根在SSR隔离树实际只跑一轮四门禁：454文件5206单测、开发/生产smoke各12，lint/typecheck/build/test全部0；S86.45%（14412/16670）、B82.53%（13548/16415）、F87.33%（3881/4444）、L88.88%（12816/14418），配置内8门禁通过。1787运行/测试/config输入零漂移，405个真实worker采样均1.4.4，bun/bunx一致，生成next-env单列。新独立SSR双遍审查无发现，未重复测试；2064指纹及21 staged diff相符。作者80604e74提交钩子后源不变，根接入后逐项1787输入与最终验证源一致，不再重复四门禁。Node SSR原4timer→0与DOM TTL/取消证据齐全；性能60样本对照及main交付尚待，不提前记A18/A24整体完成。
