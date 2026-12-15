# TanStack Query 迁移矩阵与任务计划

日期：2026-11-16。需求唯一来源：[SPEC.md](SPEC.md)。测试、门禁与证据：[VALIDATION.md](VALIDATION.md)。

## 当前阶段与授权

用户已明确授权执行T01–T10整个C端迁移、合理测试与完整验收，完成后合并main并push。不执行部署、生产付款、Core/CMS外部协议/数据库修改或凭证写入。T01–T10实施和本地技术验收已完成，包括T08c私有历史、公开auth配置、旧资源退役、SSR回收和公开依赖边界收口；最终证据与范围限制见[ACCEPTANCE.md](ACCEPTANCE.md)。Git交付以main合并及远端提交回执为准。用户随后明确不要过度测试，后续复用已通过同源证据，保留实际缺陷回归与最终全源四门禁/固定性能对照，不逐个小调整重复全量。

初始实施基准`main` / `744f976d`，现已保留并同步main的`b462f2f2`与`ae913f4c`优化。实施分支`codex/tanstack-query-migration`，worktree`/private/tmp/oneaster-query-migration-20261116`；基线worktree`/private/tmp/oneaster-query-baseline-20261116`当前为无Query的`ae913f4c`，三轮原始数据均保留。原25个在途文件已由另一任务提交，未回滚或代提交；依赖、构建与测试目录物理隔离，不复制生产凭证。方案与阶段历史保留于本文后半及VALIDATION。

## 影响面与裁决

| 影响面 | 迁移目标 | 必须保留/明确差异 |
| --- | --- | --- |
| 公共入口/依赖 | query 基础设施、各业务公共读/失效能力、轻量认证装配 | server-only、无私有跨域导入/运行时环、公开包边界 |
| HTTP/DTO | 14 个读取的显式 BFF；新增取消输入；原 DTO/parser | preview POST 为只读例外；外部 Core/CMS/SDK 协议不改 |
| 状态/持久化 | Query 取代远端读取副本；认证、草稿、执行意图保留 | 不迁移/清空已有支付和生成 intent，不持久化 Query/Mutation |
| 配置/依赖 | 实施时新增并锁定 Query 直接依赖及 lockfile | 当前 Bun/Next/React/工具链不顺手升级，不新增生产变量 |
| 异步任务 | Query 统一取消、重试、焦点刷新和订单轮询 | 5s→30s、120s、终态/拒绝/卸载；无旧新双调度 |
| 前端入口 | console、模型目录、playground历史等真实消费者 | SSR/SEO、原首页视觉、i18n/RTL/键盘、AI流式与新标签流程 |
| 测试/文档 | 既有行为用例映射、必要装配改写和风险补缺 | 不降阈值、不skip、不给未执行验收打勾 |

| 旧实现/入口 | 裁决与目标 | 旧实现退出条件 | 对应任务/验收 |
| --- | --- | --- | --- |
| `use-console-resource.ts` | 重构：各域 query hook，不保留泛用 revision/pending 管理 | analytics、support、wallet/order/ledger 消费者全部切换 | T02–T07；A07、A11、A22、A23 |
| `billing/use-wallet-refresh.ts`、wallet-overview | 重写为共享余额查询 | focus/权限/身份行为覆盖且所有余额入口统一 | T02；A01、A03、A11 |
| `_actions/console.ts` 5个读 | 改 BFF+SSR service直调 | 搜索确认无客户端/SSR调用后删除读导出，保留2写 | T02、T03；A05、A23 |
| `keys/use-core-keys.ts` | 重构列表/分页查询 | 全页面和写后列表刷新已切换 | T03；A19、A20、A22 |
| `billing/use-topup-preview.ts` | 重写：渠道查询+尾沿节流+业务失效 | 金额/能力/暂停/回访/错误行为覆盖 | T04；A08、A12–A14 |
| 两个 order-monitor | 重写为 Query 唯一调度 | 页面/历史消费者全部迁移，保留截止/退避规则 | T05；A17、A23 |
| `_actions/payments.ts` 5个读 | 改 BFF+SSR service直调 | 无读调用，2个写及原恢复仍有效 | T04–T06；A05、A15、A16 |
| `use-stripe-topup.ts`、`use-topup-form.ts` | 局部改造读取/刷新，保留执行意图状态机 | 删除的只限重复查询状态；写/恢复语义不退役 | T06；A15、A16 |
| analytics service/DTO | 保留业务与trend局部失败，改客户端装配 | 日期/分页/导出/局部失败验证 | T03；A07、A19 |
| support conversation/list + 4个读Action | 重构查询；保留mode、version、intent、附件资源 | 全读消费者、权限隐藏、冲突恢复已切换 | T07；A05、A07、A11、A22 |
| `playground/history-resource.ts` | 重写 useInfiniteQuery 消费；校验规则保留 | 列表/详情/恢复用公开hook行为覆盖 | T08；A03、A16、A19 |
| `models/catalog/use-catalog-pages.ts` | 重构分页请求；observer/校验/15s期限保留 | 快速筛选、追加失败、语言/返回导航覆盖 | T09；A02、A18、A19 |
| announcements生命周期、models/integration | Query管理读取，保留公告发布时钟与接入选择身份 | 公告过期/失败/后台与示例切换、错身份、重试覆盖 | T09；A19、A25 |
| playground video-models、showcase manifest JSON | Query管理选项/manifest；文件准备状态机保留 | 模型锁、版本/hash/digest、30s与文件释放覆盖 | T08；A19、A21、A25 |
| playground wallet fire-and-forget | 改为共享余额精准失效，有消费者才读取 | 完成事件使余额刷新，无消费者无无效丢弃式读取 | T08；A22 |
| 导出、上传/二进制、preview退出命令 | 保留直接执行，明确为Query例外 | 原取消/失败/来源/资源释放均保留 | T03、T07–T09；A21、A23 |
| auth controller、AI SDK、媒体资源 | 不迁移核心状态机，仅连接身份/完成事件 | 不为统一库重写认证/流式/Blob生命周期 | T01、T08、T10；A04、A16、A21 |
| ledger service | 保留forbidden、无真实账本调用 | BFF/页面按现状拒绝，无自动重试/假数据 | T03；A05、A11 |

目录列的是当前职责入口，不要求新旧文件一一镜像。旧私有测试装配可以改写；独立业务预期必须保留，覆盖去向见 VALIDATION 的逐组映射。

## 实施任务图

状态权威来源为下表，依赖的运行时契约核验通过后才可改为就绪。方案通过只作为实施输入，不能替代运行时验收。开发编译器在到达任何业务请求前持续重载的装置问题单独保留为最终验收闸门，不把它记为业务通过，也不阻塞已核验契约的独立下游实现；T10仍须闭合相关两模式验收后才可合并main。

| ID | 交付结果 | 依赖 | 写入范围 | 验收/需求 | 状态、代理、尝试 |
| --- | --- | --- | --- | --- | --- |
| T01 | 固定生产基线、版本、公共/账号作用域与认证装配、错误/transport基础设施 | 无 | package/bun.lock、lib/query、auth轻量装配、locale根布局、对应测试/架构检查 | R01–R07、R13、R15；A02–A07、A09、A10、A18；锁定测量噪声与预算 | 已核验；初次/root/query_t01，F1/root/query_t01_fix1，复核/root/query_t01_verify；修复1 |
| T02 | 首个垂直单元：余额首屏→BFF→Query→焦点/权限恢复 | T01 | billing余额、console account实际消费者、wallet BFF、邻近测试 | R01、R03–R07；A01–A03、A05、A09、A11 | 已核验91be655c；F2复核及装置修后双模式支付/四门禁通过；初次1、修复2 |
| T03 | 密钥列表/命令刷新、用量与账单拒绝态迁移 | T02已核验运行时契约 | keys、analytics、ledger、相应页面/BFF/console Action读导出、测试 | R05、R07、R12–R14；A07、A11、A19、A20、A22 | 已核验c742cf9d，根集成四门禁通过；初次/root/query_t03，F1/root/query_t03_fix1；初次1、修复1 |
| T04 | 能力与单渠道预览BFF、200ms尾沿节流、预览UI | T02已核验运行时契约 | billing能力/预览/共享输入、相应BFF、payments读导出、对应单测/E2E | R04–R09；A06、A08、A12–A14 | 已核验，根合成四门禁通过；初次/root/query_t04，F1/root/query_t04_fix1，F2/root/query_t04_fix2；初次1、修复2 |
| T05 | 订单详情/统一历史Query，唯一轮询调度 | T04 | billing订单/历史、对应BFF、payments读导出、监控测试/E2E、account/query仅官方Options类型透传 | R07、R11；A11、A17、A19、A23 | 已核验233c4e56与根合成四门禁；/root/query_t05、/root/query_t05_fix1；初次1、修复1 |
| T06 | 支付命令连接新查询，保留同步锁/原意图/未知恢复 | T05 | billing执行与确认/标签、写Action必要适配、App装配测试/E2E | R09、R10、R14；A13、A15、A16、A22 | 已核验bfeefb43及根合成；/root/query_t06；初次1 |
| T07 | 工单列表/会话/引用查询及写后失效 | T03 | support、对应App/BFF、support Action读导出、测试 | R03–R07、R12–R14；A05、A07、A11、A19、A21、A22 | 已核验b306a789与根合成四门禁；/root/query_t07、/root/query_t07_fix1；初次1、修复1 |
| T08 | 生成历史/详情、video-models、manifest JSON查询与执行完成/余额刷新 | auth恢复T08a依赖T02；公开JSON T08b依赖T01/T09；私有历史/完成失效T08c依赖T06/T08a/T08b | playground/history、image-to-video、showcase-manifest、request-recovery读适配/消费者及既有API必要取消适配、轻量auth/query恢复proof装配、业务公共入口、测试 | R03、R10、R12–R14、R16；A03、A16、A19、A21、A22、A25 | 已核验；T08a/T08b/T08c完成，独立双遍无发现，最后receipt差异已纳最终全源四门禁 |
| T09 | 模型目录/接入示例/公告公共查询迁移，SSR/懒加载与发布时钟保留 | T01；最终核验另依赖T02公共Provider卸载修复 | models/catalog/integration、announcements、公开Query装配、preview-notice边界核对、现有API必要适配、测试 | R01、R02、R12、R15、R16；A02、A18、A19、A25 | 已核验公共切片dd508849及最终集成；/root/query_t09、/root/query_t09_fix1；初次1、修复1 |
| T10 | 全消费者收敛、旧接口清理、独立审查、完整门禁与性能对照 | 全量依赖T03、T06、T07、T08、T09；公开auth配置前置只依赖T01/T08a；旧console resource退役T10a只依赖T02–T07消费者退出；统一SSR回收T10b等待上述源冻结集成 | 仅前序实际范围、auth站点配置/BFF及消费者、旧导出/状态器/覆盖率匹配、SSR回收策略实际调用、文档与验收 | R01–R16；A01–A25、无未处置重要发现 | 已核验；全消费者收口、SSR GC红绿、独立审查、最终5209单测/24smoke与固定性能对照完成；公开JS超预算已闭合 |

默认串行推荐顺序：T01→T02→T03→T04→T05→T06→T07→T08→T09→T10。表中依赖表示真实前置，不把顺序方便伪装成技术依赖。T09 有潜在独立性；仅在有物理隔离 worktree、明确契约和集成办法时并行。

## 任务输入与核验

所有任务输入：当前 AGENTS、SPEC、VALIDATION、实际 HEAD/status、前序核验产物、所属源码与既有测试、package/配置/架构约束。涉及 Next 修改时先查当前安装文档；不得照用规划时版本假定。

T01 先形成基线与作用域设计证据；版本核实后只安装本次 Query 直接依赖，不复用 transitive SWR 作为项目标准。T02 必须真正贯通服务端鉴权、owner、首屏、水合、HTTP读取、UI和权限隐藏，不能只完成工厂后批量套库。T03/T04 复用已核验的垂直单元规则，发现基础契约需改变时先同步规格再改消费者。

每个资源切片允许短期新旧代码共存，但同一页面资源只启用一套调度。完成时核对全部调用方、同步公共导出与测试、删除已无使用实现；通用 use-console-resource 直到最后一个消费者迁走才删除。SSR 读Action依赖也必须迁移，不能只搜索客户端。

T05需针对同资源消费者交错挂载验证有效周期只读一次，不能把在途去重当作轮询频率已合并。当前安装query-core的QueryObserver各有refetchInterval计时器；5s间隔两个错时observer可能形成重复周期。领域策略须复用Query完成调度与共享截止/退避，不恢复旧monitor第二套fetch状态；验收用真实业务hook、快速响应及错时挂载观察HTTP周期，而非断言库私有实现或某个定时器字段。

T03修复已用真实query证明：只active invalidate对没有旧缓存的写前在途读取会继续合并，旧结果可覆盖写后失效。后续T06/T08的余额/历史/用量等确认事件也必须用实际消费者验证此边界，按业务确认时间精准取消旧读后刷新相关活跃资源，inactive不强读、其他owner/epoch不受影响。不能为了合并普通同版本读取，丢失已确认业务变更后的新鲜度；也不能泛化成任何重试都取消共享请求。

T08/T09 已按SPEC客户端通道清单承接history、video-models、manifest、集成和公告；T10再扫描全部实际fetch、请求包装器与Action消费者，核对无遗漏。服务端读取、认证、AI流式/恢复、二进制下载、上传、预览退出和业务执行监控保留已列理由；其余客户端JSON远端副本必须进入所属Query，若后续新增入口，按实际路径补齐其所属任务和验收，不得以“14读已迁完”代替全客户端收口。

T08必须闭合共享账号查询在公开playground中的身份恢复装配：T02审查确认`useConsoleQuery`在没有ConsoleRecoveryProvider时仍可rejectIdentity，而同owner/revision的静默恢复不会自动确认该closure。当前console消费者有恢复Provider；公开消费者迁入时须通过轻量通用边界接入既有auth恢复，不能让playground依赖console UI，也不能通过无条件解锁绕过身份确认。T08需补公开消费者401/会话变化后恢复读取及迟到closure无效回归。

### 全新代理与工作区

实施授权后由协调者唯一派发；每个任务、修复、重试、独立复查都新建 `fork_turns:none` 代理，默认继承模型。每次 brief 包含当前任务、最终规格、版本、前置证据、写入白名单、验收与禁止动作；子代理不再委派。写入重叠默认串行；并行实现必须独立 worktree，不能共享 node_modules 中会被修改的产物或 Next 构建目录。

每项默认首次加最多两次修复；重复阻塞且无新证据提前保留未完成，继续独立可做任务。协调者读取实际diff/测试产物后核验，不能凭代理“完成”推进。独立审查使用另一全新只读代理，重点核对 SPEC不变量、迁移前后行为映射、账号/权限/并发/支付恢复、secret与资源生命周期。实现者自查不算独立审查。

## 验证与失败归因

每个切片先运行相关行为用例。保留正确行为可以初始为绿；已知缺陷回归先取得因症状失败的证据。新语义用新时间轴和契约证明，不将旧400ms测试机械改为200ms，不让语法错误/缺依赖冒充目标失败。

有运行时代码的里程碑及最终版本执行 `bun run lint`、`bun run typecheck`、`bun run build`、`bun run test`，再按 VALIDATION 跑定向两模式 E2E。Next构建/浏览器进程串行运行，不相互覆盖产物。覆盖率沿当前真实匹配，不缩小范围、不降低阈值；旧resource移除时将承载同职责的新文件纳入等效原门禁，并补实际遗漏，不能用失去匹配来消失门禁。

失败分为迁移偏差、原有缺陷、装置问题、环境阻塞，保留命令、日志、触发条件与责任；修复是否属于本任务由证据决定。历史开发登录阻塞不预判当前失败，也不以生产或通用smoke替代支付开发验收；复现后按当前范围处理，未解决则对应验收仍未完成。

## 回退、清理与交付

本次不改变持久化格式、Core API或数据库。实施以已核验切片提交，回退到最近完整切片；先停止对应新调度再恢复旧消费者，不能双轮询。回退只回代码，不能撤销真实订单、清空合法原intent或重放写入；若后续确需持久化格式变化，另立兼容/迁移要求后才能实现。

旧Action导出、兼容别名和状态器在消费者清零且测试替代已核验后删除，不永久双轨。每个阶段报告版本、文件、用例、覆盖率、两模式运行结果、性能原始数据、未决项与审查处置。只有A01–A25、完整门禁及重要审查闭合，T10才能已核验。真实付款/部署未授权时不得扩展，若未来用户将真实环境列为硬验收而凭证/预算不足，对应项保持未完成。

## 最终收口记录（2026-11-17）

T10b提交80604e74已合成0a6b47cd：真实Node SSR四个有限GC timer红→零，浏览器TTL不变；全新独立审查无发现。根全源四门禁454文件5206例、24smoke通过。该源60个生产性能样本时延符合冻结容差，但首页/模型页脚本新增25725/25974字节，超过20480预算；原失败报告保留，未据此合入main。

最终依赖边界任务在codex/tanstack-query-bundle独立worktree完成18个明确路径，清单保存public-bundle-fix/changed-paths.json。四个缓存函数签名与函数体逐字迁至billing/cache和analytics/cache，读hook/parser留原query入口；消费者、架构限制与测试同步，公开console闭包从六个读装配文件收窄为两个cache入口。根布局经显式continuation入口引用原Provider，生产manifest不再带入四套试用UI。HTTP/DTO、持久化、时长、owner/epoch、支付和取消语义不变；规格与实现同提交更新。

第一轮cache拆分仍超预算，原证据保留；第二轮同冻结探针只复测两个公开场景，首页336755字节、模型页388914字节，相较原main减少167094/144527字节，原预算通过。探针、观察窗口、阈值不变，无人为延迟加载，未重跑60份时延。新独立审查两维均无有效发现，零额外测试。

最终实际源一轮四门禁全过：454文件5209单测、开发/生产各12smoke，八个配置覆盖率门禁通过。1789个运行时/测试/配置输入零漂移，Bun/bunx及402个实际worker采样均固定1.4.4。后续仅文档与Git集成，按完整源指纹等价复用，不重复整套验收。历史记录按当时版本保留，当前状态以开头任务表和ACCEPTANCE为准。

## 方案阶段工作记录

该阶段协调者`/root`负责规格、任务映射、基线与文档核验，并将仅三份方案文档集成为`744f976d`；该阶段无产品实现者。下列旧记录不代替当前实施表。

| 工作 | 代理/上下文 | 当前证据 |
| --- | --- | --- |
| BFF/认证/恢复只读审计 | `/root/query_contract_audit`，fork_turns:none，第1次 | 已回报；确认14读8写、ledger拒绝、现有owner headers、Origin/部分失败/secret边界 |
| 现有测试映射只读审计 | `/root/query_test_audit`，fork_turns:none，第1次 | 已回报；确认防抖与节流测试差异、两模式入口、历史开发前置限制 |
| 完整规格独立只读审查 | `/root/query_spec_review`，fork_turns:none，第1次 | 3个P2与1条边界建议已核实并同步三文档修订 |
| 修订版独立复核 | `/root/query_spec_verify`，fork_turns:none，第1次 | 通过，无阻碍实施的具体缺口；静态方案验收，不是产品验收 |
| 方案完整性/引用与Git集成 | `/root` | 16需求/25验收/10任务、14读取、11本地链接检查通过；最终Git提交/推送结果以交付提交为准 |

只读审计者未写项目文件、未执行真实支付；工作区隔离要求在本轮文档 worktree 落实。后续恢复先核对当前HEAD/status、本文任务状态与最新规格，不假定 main 仍在基准提交，也不复用已经结束的代理承担新任务。

## 实施代理与恢复点

实施由协调者唯一派发，每个下表代理均`fork_turns:none`，已结束代理不续派。源码写入同一worktree始终串行，文档由协调者单独维护；性能基线使用另一个物理worktree。

| 工作 | 代理/尝试 | 当前证据 |
| --- | --- | --- |
| T01基础设施 | /root/query_t01；初次1 | 相关241例、lint/typecheck通过；首次独立审查发现2项待修 |
| 固定基线与性能探针 | /root/query_baseline；1 | 已冻结并集成3探针、60份原始样本，60/60通过，另有2项旧业务UI失败待T04 |
| T01首次独立审查 | /root/query_t01_review；1 | P1跨账号placeholder、P2缺省message信息丢失，均已交新代理修复 |
| T01修复 | /root/query_t01_fix1；修复1 | 红灯已证实；11文件253例、lint/typecheck/diff检查通过，源码已冻结 |
| T01修后独立复核 | /root/query_t01_verify；1 | 通过；严格PATH下10文件246例及3个无数据手动refetch检查通过 |

T01严格Bun1.4.4阶段四门禁已通过：lint、typecheck、build、test；386文件4576单测，开发/生产通用smoke各12例。覆盖率和边界见VALIDATION。T02与T09依赖已就绪；后者可在独立worktree并行，不共享构建/依赖目录，与T02写范围分离，集成后重新验证。

T01保存为`b9cd4c35`。T02由`/root/query_t02`在主实施worktree继续，源码写入限余额/通用BFF取消与身份恢复接缝，文档仍由协调者维护。T09由`/root/query_t09`在`/private/tmp/oneaster-query-public-20261116` / `codex/tanstack-query-public`独立实施，基于同一已核验提交，限models/announcements公开读取，不改共享根/auth/console/query基础设施；它完成后先核验再整合，不以分支测试代替最终集成证据。

原main的25个在途文件已由另一任务提交并push为`b462f2f2`，主工作区现干净，原合并协调问题已解除。T02/T09在安全暂停写入后同步新main：主实施合并为`7065b58f`，公共分支合并为`9d12c5cf`，保留全部T01和T09已有7个在途文件。协调者核对AuthAccountQueryProvider、新RouteMessages及根消息裁剪共存，实际6文件69例及typecheck通过后通知继续。最终集成仍重验，不把合并前四门禁当最终结果。

旧744基线输出保留，新的直接比较基线改取不含Query的main `b462f2f2`，冻结探针不变，避免将另一任务SSR优化归因本迁移。所有基线证据在实施/基线worktree的`output/query-performance/`中，结束前转存到主工作区本任务专属输出目录。

新全新代理`/root/query_baseline_main`完成main-b462f2f2固定探针60/60、prod/dev小范围各2/2，所有环境与3探针hash和旧版相同；已复制最终数据。T09的0卸载计时器有效断言发现共享PublicQueryProvider缺口，T02已取得2例红绿并实现lease清理，故T09最终核验新增该依赖，原断言不放宽。T09另有开发creation单例在trace收证时出现reload/listbox失败，已派新只读`/root/query_dev_compare`对照并发Vitest之外的真实情况，不以此前22通过抹掉失败。

T02源码已冻结并释放写入权：严格lint/typecheck、59文件657例、完整unit392文件4626例通过；生产专项3/3，开发3例均在登录前置失败（未到wallet），待独立归因和集成后验收。日志/coverage/trace在`output/query-migration/t02/`。T09已提交22文件3a863110并交出.next：219例中218过/1公共cleanup依赖失败；最终runtime开发22通过，较早生产22检查点不算最终版本。独立`/root/query_dev_compare`在b462与3a863110无并发Vitest/源码写入各跑creation单例一次均通过，历史19条Turbopack restart触发整页reload的机制已确认，但上游原因未证实；两边同有aside inert warning，不能归因本迁移。原证据均保留，最终集成需重验。

集成保存为`a3843dab`。全新只读代理`/root/query_t02_review`实跑80例通过，并用隔离真实消费者探针证实2个P2：身份边界后旧同账号失败SSR绕过bootstrap；首次临时错误永久关闭focus/reconnect。`/root/query_t09_review`实跑124例中123过、1原0timer断言失败，证实取消的fetch finally在clear之后重挂GC；另用真实hook/parser证实合法跨页重排被旧页判重拒绝。T02由新代理`/root/query_t02_fix2`修前3项；T09目录由`/root/query_t09_fix1`在独立worktree修复，均需红绿和重新核验，不降低断言。

独立浏览器代理`/root/query_integrated_dev`在干净detached `a3843dab`及独立依赖/Next目录执行：T02开发3/3通过（分1例与2例定向运行），本轮无登录重载阻塞。一次带标题锚点的grep未收集测试，单独保留，不计行为失败或通过。最终公共生产及integration专项仍在运行；这些修复前证据不能替代修复后的集成门禁。

该固定快照浏览器验收最终33/33：T02开发3，T09公共生产22，integration生产/开发各4。7条开发trace无Turbopack restart，历史间歇故障不能据此认定消除。53份报告/log/trace/截图已复制到主实施worktree `output/query-migration/integration-a3843dab/`；runner第二plan清掉普通目录19例trace的限制如实记录，完整结果log保留，不重复跑已通过用例补trace。14个自有端口释放，9090未变动；无全量门禁或覆盖率。

修复交接：T02 F1只改4个Query生命周期/账号适配及回归路径，先26例中12按症状失败，再26/26、扩大9文件102/102通过；严格lint/typecheck/diff通过，日志在`output/query-migration/t02-fix2/`。即刻清缓存后等待cancel收尾只destroy捕获的旧Query，不延后clear同client的新账号缓存；失败SSR使用相同bootstrap门禁，临时初始失败只关闭mount重读、仍允许focus/reconnect。T09 F1在独立worktree提交`7cea76c1`，已集成为`c7714a65`，只改catalog hook和测试，合法跨页重排红绿、8文件68例及lint/typecheck通过。二者等待修后独立复核与阶段全门禁，下游尚未派发。

F1保存为`dd508849`，协调者严格四门禁全部通过：394文件4659单测、开发/生产各12smoke，覆盖数字见VALIDATION。修后独立`/root/query_fixes_verify`实跑135例通过，另真实隔离探针证实旧SSR拒绝在人工成功后可被新consumer重播；交T02 F2新代理`/root/query_t02_fix3`，以Query/epoch中的弱消费身份消除重复，不将timestamp假定唯一版本，保留真正新拒绝。根同步SPEC后才允许改源。

`dd508849`根开发支付3例再次全部在登录前失败，尚未进入余额/支付；保留`output/query-migration/t02-t09-integrated/payment-dev/`日志及trace，不以此前独立worktree通过覆盖。本次命令退出并释放.next后F2才可写入。新只读`/root/query_dev_failure_audit`只分析该批已有trace与旧证据，不启动服务/改源；原因未证实前不盲重跑。

T02 F2已冻结：仅account/query与wallet-query-recovery两个路径，正式旧拒绝重播回归先4失败/12通过，最终本文件17/17、扩大9文件104/104，严格lint/typecheck/diff通过；证据`output/query-migration/t02-fix3/`。共享弱消费记录不保存DTO，外层重包仍识别原AuthResult；新结果对象即使时间相同或更小仍安全拒绝，人工恢复在途不因新消费者被取消。待全新复核和集成门禁，未跑项不计完成。

F2保存为`cc56bd90`。新只读`/root/query_seed_final_review`复核无重要发现，6文件59例加3个隔离真实hook/HTTP探针通过，覆盖跨Provider共payload、StrictMode新鲜SSR零HTTP及新拒绝取消人工恢复/防迟到成功。协调者在同冻结版本四门禁全部通过：394文件4666单测、两模式各12smoke，覆盖见VALIDATION。T02仍待开发专项的编译器重载诊断，不将该环境失败写成通过。

T09最终源由新只读`/root/query_t09_final_browser`在独立`dd508849`两模式各22/22通过：loading6、views9、prices4、公告3，原配置30s/expect10s/零retry，无重跑；1942个tracked文件hash不变。29份报告/log/trace保留在`output/query-migration/t09-final-dd508849/`。共享GC修复、独立135例复核与该版本四门禁已通过，公共切片核验完成。后续cc56仅私有SSR消费守卫，不更改公共切片；最终根/其他模块集成按T10重验，不重复无新风险的单域用例。

新`/root/query_dev_internal_trace`在主实施同路径、保留29个warm缓存文件、DEBUG unset且无其他Next/源写入下，仅NOW 1例加官方internal trace再次登录前60s失败；未运行余2。110149792字节内部trace和相关产物已保全，HEAD为仅doc变化的`05332de8`，运行时代码同cc56；后续只对副本离线分析。此结果支持开发装置闸门未闭合，不宣称框架根因已找到。基于已实跑BFF/SSR/隔离/恢复/取消测试、F2独立59+3及同版本四门禁，明确核验T02运行时契约供T03/T04复用；开发支付验收仍待T10收口，最终标准不降低。并行T03/T04使用预建物理隔离worktree及独立依赖，不改主实施源码或干扰离线trace。

T03由新`/root/query_t03`在`/private/tmp/oneaster-query-console-20261116` / `codex/tanstack-query-console`实施；T04由新`/root/query_t04`在`/private/tmp/oneaster-query-preview-20261116` / `codex/tanstack-query-preview`实施，均从`05a75a38`及独立已安装锁定依赖开始。T03限keys/analytics/ledger及console读Action；T04限能力/preview/金额输入及payments对应读Action，必要account/query业务enabled组合仅归T04。共享billing/server导出和页面认证测试仅改各自职责，集成冲突由根核对；两者不改docs、generic Query、auth或frozen probes。最终写Action/订单调度仍归T05/T06，不提前重写或保留永久兼容双轨。

新`/root/query_dev_cache_control`在同主实施路径保全29个原cache文件后仅改变官方dev cache位。B=false原NOW单例11.2s通过、1 login doc/0restart；原29文件SHA+mtime未改。恢复原config SHA后A2=true再次60s失败、75 login docs/74restart、0HTTP4xx/5xx，未跑第三轮。两轮全部服务/端口清理，配置恢复原SHA，开发窗口已释放。基于此单变量控制，仅对既有E2E fixture关闭dev持久缓存，先同步SPEC，再由新代理实现最小配置与原业务验收；不全局关闭开发缓存、不更改生产build、Next版本或任何有效断言。原native缓存内部缺陷仍不冒称已定位到具体源代码修复。

新`/root/query_dev_cache_fix`仅改next.config.ts并提交`91be655c`，既有E2E环境关闭dev持久缓存，普通dev/生产build配置保留。原warm cache下开发3/3（DEBUG/internal tracing unset，三trace0restart）、生产3/3及完整四门禁通过；394文件4666单测、两模式各12smoke，覆盖见VALIDATION。首轮开发前后47个cache文件SHA/mtime相同；后续正常build/fulltest/production后live cache目录不存在，未手工删除，不扩称全程保持原cache。61份证据在`output/query-migration/dev-cache-fix/`。T02切片核验完成，T03/T04在各自Next空闲时合入这一共同祖先再执行开发专项；最终T10仍验证合成版本。

T03初次实现四门禁通过：401文件4719单测、两模式各12smoke；关联36文件366例、4个实BFF26例、公共轻量analytics失效等测试通过。按两模式15项选择进行验收：production原14过/1导航前置race，补真实dashboard数据就绪后目标单例通过；development默认6workers 9过/6预算超时，15trace均0restart且均进入业务，改固定单worker仅复验6项，5通过。最后expiry例的整页route.fetch/fulfill触发LNA/恢复缺失，改仅POST捕获Action、原生reload Response读SSR后单例通过，保留精确Core/SSR时间与时区断言；不是产品修复。最终哈希和生产该装配复验仍由作者交接，不重复已过业务。

全新`/root/query_t03_review`只读核对51个冻结文件hash、定向8文件50例通过；真实4探针同key create/revoke2通过、不同活跃page2消费者2失败。`invalidateKeys`仅mark stale+当前页load，其他活跃分页不会立即更新，A22有缺口；未作为取舍接受，待新repair代理修复。analytics30s内新鲜条件cache复用符合既定策略，不因与keys显式强刷不同而误报。T03作者只收尾E2E/提交，不续改已受审runtime。

T04已合入共同91be装置，相关51文件571例通过；首个完整里程碑399文件4717单测、两模式12smoke通过，最终版含离线准备不可恢复后自动支付、cap开始即禁旧报价/取消及完成同内容重读、单retry owner测试尚在验收。支付页相同网络错误聚合明确覆盖cap与preview；旧cap测试两份同network各一toast的2条数量不作为目标保留，按SPEC改1条但保留两卡禁用/草稿/零create保障，要求red→green，不吞异错或新重试轮次。

T03初次冻结`9c0510f9`共54路径，旧4读Action/2旧hook已删除。新F1代理在同物理worktree接管（作者已结束）提交`527e637a`仅3路径：keys/query精准cancel后active invalidate、10个新行为回归、lastpage按真实page DTO适配。正式7红/3绿后10全绿，active-only/no-cancel另1红/1绿证明必要性；402文件4729单测、两模式12smoke及真实keys创建/secret/预算/撤销各1通过，覆盖见VALIDATION。仍活跃的旧page2与目标page1各读一次是A22新要求，旧仅1读数量不保留，不引observer-count/flushSync调度。

新只读`/root/query_t03_fix_verify`实跑14文件141例和11真实probe全部过；父版本4探针2红/2绿、active-only2探针1红/1绿，确认P2闭合，无重要发现。取消未伤owner/issuer/epoch和wallet/analytics/key-models在途读，旧响应success/401/403不覆新DTO。1653冻结输入无漂移；115份初次证据（约103MB）和26份F1证据已复制主实施output，独立probe也保全。根正在no-commit合入该分支及本次同步文档，完成集成四门禁后T07方可就绪；T04仍在独立worktree，不以分支绿灯替代合成版本验收。

T03已合成为`c742cf9d`，核对除根的3份同步文档外与`527e637a`无任何源码/测试/配置差异；无冲突。协调者在冻结合成版本严格串行四门禁全过：402文件4729单测、开发/生产smoke各12，覆盖S85.58/B81.47/F86.06/L88.02，配置匹配门禁通过。原始集成日志及summary位于`output/query-migration/t03-integrated/`。T03切片完成，T07就绪；预建support worktree从9c0510f9快进到此已核验集成及当前文档后才派实现者，独立依赖不共享构建。

T07由新`/root/query_t07`在`/private/tmp/oneaster-query-support-20261116` / `codex/tanstack-query-support`从已核验文档提交`e03722f0`实施，依赖/构建独立。确认引用旧service raw读既有`/api/task/self`和`/api/log/self`，授权最小扩展ConsoleEndpoint及transport只GET白名单、真实Origin透传，改references消费ConsoleRequest共用signal/parse，不暴露raw access通用口。共享业务enabled由T04提供，T07不并行改account/query；其余BFF/parser/SSR先行，待核验基础合入。bootstrap/admin撤权须处理已缓存内容，不能只enabled=false留下旧数据。

T07确认旧命令403/404撤权必须保留，而现有useConsoleQuery仅在读取/SSR产生私有ConsoleReadError标记。为避免support再造权限框架，先同步SPEC批准资源级reject(error)及已核对的enabled配置，以独立小前置承接，基于已核验e037源、只取T04已独立核对的shared enabled改动，不拉未通过审查的billing实作；后续交新代理核验后合入T07。原读取/SSR/F2消费规则与普通命令错误反馈不改。

共享接缝代理已用真实AuthProvider+AuthAccountQueryProvider复现恢复缺口：命令/读取身份拒绝→自动restore network失败为unavailable→查询子树卸载→手动restore成功同owner后auth authenticated/revision0，而scope仍disabled。原确认在失败时不能成功，后恢复没有identityBoundary。完整probe与日志在该独立worktree的`output/query-migration/command-rejection/auth-recovery-gap-probe.*`，不是新增接口缺失TypeError。此现有高可用缺口明确归T08已计划的全站auth恢复桥：通用scope提取捕获epoch的确认factory，auth既有装配处连接每次明确成功的restore；不改Core/认证协议或重写auth控制器。T07接缝先交付，最终A03/A11/A24必须闭合，不能以目前阶段四门禁掩盖。

T04初次提交`7de5aa30`的最终门禁401文件4724及24smoke通过，覆盖85.71/81.64/85.95/88.16；首轮两模式13路径证据已齐、正向ready计数单例修订两模式通过。独立`/root/query_t04_review`18文件170例过，真实5症状probe红，发现prepare await后只scope不校验业务source仍可create、cap focus/reconnect被关2个P2。F1提交`035a7ad7`仅7路径，正式14例9红/5绿→全绿、门禁402文件4734及24smoke、两模式3支付过，覆盖85.73/81.66/85.99/88.17。原“已发起NOW create跨SSR”的夹具仅补与Stripe相同await create正向前置，未改锁/意图/写次数保障。

F1独立`/root/query_t04_fix_verify`18文件153、旧5probe与27新probe过，未发现非法创建/空额HTTP/旧scope/离线重放；另真实focus/deferred Stripe Panel2例同症状红：合法取消create0/quote aborted/popup关闭，却误报cancelled toast。该R06缺口交新F2只修准备阶段aborted静默，不碰已发送支付unknown/attempted、错误反馈或共享account；四门禁/最小两模式Stripe仍待交接，T05未放行。

共享接缝`2a83ef12`只5路径（基于e037不含未验收billing），新增enabled/reject，405文件4749+24smoke及117相关测试过，覆盖85.50/81.42/85.97/87.94。独立`/root/query_command_rejection_review`10文件108过，4个真实async旧refresh probe红：旧enabled与live refetch错配。新F1在原独立worktree只修key/gate/lifecycle receipt与安全返回值；为Promise返回同步真实ignore调用显式void，相关源码/断言语义不改。T07按公共{data,error}消费，待该前置核验，不复制receipt框架。

T07针对SSR撤权已接受按private client/当前epoch有限资格标记，永久禁用该epoch对应模式的子SSR种入，重新grant走BFF；不采用structural-sharing引用相等或仅已见payload WeakSet。已实证support并行metadata网络失败+messages403、capabilities网络失败+account401/403/停用被旧service普通错误顺序掩盖，域内最小改拒绝优先且保留普通错误顺序，真实Handler/Query/组件红绿。截图旧blob全缓冲遇超限不结束流5s负对照失败，域内受限PNG reader支持signal/cancel，2文件14例过；不把Blob纳Query。上述均在support范围，不越界修wallet/analytics；最终T10盘点相似复合读。

共享接缝F1已冻结`ee76465b`（父`2a83ef12`），18路径、16文件175定向例及四门禁407文件4778例全部通过，覆盖85.50/81.44/85.92/87.93；新只读`/root/query_command_rejection_f1_verify`核验中。T04 F2已冻结`07b53a0e`（父`035a7ad7`），只2路径，真实取消回归1红/3绿→4绿、定向7文件61例，四门禁403文件4738及两模式各12smoke、Stripe各2业务E2E通过，覆盖85.73/81.66/85.99/88.17；新只读`/root/query_t04_f2_verify`核验中。上述分支门禁均不替代合成版本验收，未放行T05。原始初次/F1/F2与共享接缝证据已转存实施worktree专属output。

协调者新核对main已推进到`ae913f4c`，工作区干净；该独立SSR/消息裁剪优化尚未合入迁移分支，不能覆盖其成果。最终集成须保留该提交并处理与已迁移keys/analytics的行为重合。现有`b462f2f2`及更早基线原始数据继续保留；直接性能比较须补相同冻结探针在`ae913f4c`上的60样本基线，避免把另一任务的SSR优化归因本迁移，预算规则和探针不变。

T04 F2新独立`/root/query_t04_f2_verify`实跑正式7文件61及原focus/6种post-create交错probe合计7例全过，1962冻结输入0变化，无重要发现。根合入`07b53a0e`时只2个冲突：billing/server同时保留ledger与capabilities导出；console-page-auth测试合并两切片SSR直接读取入口及其owner mock，保留原身份/账号断言。当前合成版本待根四门禁，未放行T05。

共享F1独立`/root/query_command_rejection_f1_verify`165相关例绿，但13外置probe11绿/2红，父版本同症状红：a→b commit后layout立即refresh，receipt是b、Observer到passive才换key，仍发a且可能返回未读过的b seed为成功。此原key守卫未闭合交新`/root/query_command_rejection_fix2`最后F2修复，限account Query实现及同域回归，不把合法layout入口禁掉、不另造远端副本。T07仍等已验接口，已知T08恢复桥不夹带。

根T04合成版实际四门禁全过：411文件4801单测、开发/生产smoke各12，覆盖S85.61（13845/16171）/B81.50（12891/15816）/F86.23（3696/4286）/L88.06（12303/13970），配置内分区门禁通过。1671运行时/测试/配置输入冻结无变化，定向8文件54例过，日志在`output/query-migration/t04-integrated/`。T04支付切片完成、T05就绪；共享refresh F2仍单独待审，最终验收不忽略此已知缺口，T05不并行写共享account Query。

T04根验收提交`6aa39285`，提交后1671冻结输入仍零变化。T05由新`/root/query_t05`从此版本在`/private/tmp/oneaster-query-orders-20261116` / `codex/tanstack-query-orders`实施。除订单/history范围，最小授权account/query的Options只增加官方refetchInterval/refetchIntervalInBackground/placeholderData类型透传；不改共享refresh实现。优先真实测试官方轮询，不能未经实证就预建WeakMap订阅/计时器替代库调度。旧history失败切页仍显示原授权页的有效保障保留，不能以placeholder仅pending可用代替失败恢复；导航参数可保留，远端DTO不复制。

根同步main `ae913f4c`时保留其全部SSR、消息裁剪及公共读取共享改进；3处冲突涉及已退役use-core-keys及keys/analytics旧resource调用，继续使用已验收Query去重与写后强制失效，不恢复旧hook。第一次冲突清理脚本输入编码错误后，架构检查因剩余标记失败，诊断原样保留；清除标记后重冻源，重新完整四门禁，未将失败算通过。此合成版尚待验收；最终另补相同冻结探针的ae913基线60样本。

main合成版冻结后四门禁全过：412文件4814单测、开发/生产smoke各12，S85.69（13863/16177）/B81.60（12916/15828）/F86.31（3702/4289）/L88.15（12327/13983），配置内门禁通过，1680输入零漂移。证据`output/query-migration/main-ae913f4c-integrated/`；旧冲突清理诊断另存同级pre-resolution-diagnostic，不混作绿灯。未推送，T05/T07等仍独立推进，最终基线比较尚未执行。

main合成保存为`64411d3a`，提交后1680输入仍一致。共享F2 `3dbbd520`（父ee76465b）只2路径，改用绑定已提交key/queryFn的官方QueryCache.build/Query.fetch；3症状正式红→绿、新增6例、原175例及13独立probe全过，四门禁408文件4784及24smoke通过，覆盖85.59/81.53/86.02/88.03。全新`/root/query_command_rejection_f2_verify`复验13原probe及17文件181正式例全绿，无重要发现，源码clean。T07已放行从e037直接快进该共享分支，避免拉入并行未需要的支付/main文件；根也正在合入同一提交，只2处冲突采用完整F2实现与测试。原enabled的权限组合保障转由console-query-refresh/reject及既有read-denial组覆盖，不丢失业务断言。

根接缝合成首轮lint准确暴露T04后新增的2条卡片重试事件和2条capabilities测试act未适配Promise返回（F1原基不含T04）。仅在payment-topup-panel与capability-preview-query测试4处显式void/同步事件包装，不改业务、预期和Query实现；保留失败日志，重新冻结后完整四门禁，不以分支绿灯代替。

共享接缝根合成四门禁全过：417文件4867例，开发/生产smoke各12，覆盖S85.70/B81.63/F86.28/L88.16，配置内门禁通过。1686冻结输入无变化，额外支付4文件25定向例通过；F2源码与3db逐字一致，仅外围4处同步void适配。证据`output/query-migration/shared-command-rejection-integrated/`及同级作者F1/F2/独立review产物；T07已快进3db开始本域完整验收。T08真实恢复桥仍为必修，未计已解决。

根合成为`d097fd23`，提交后1686输入仍一致。新只读`/root/query_composite_read_audit`在独立64411d3a树实测余额account503掩wallet403/401/404，以及analytics stat/logs503掩其他支路身份/权限拒绝，实际旧DTO仍显示且401未触发恢复；18探针原11红/7绿。核对现有analytics领域后明确：trend404本来是可保留totals/items的局部失败，不能照全局资源404规则升级，故该1条过宽预期不采纳；其余10条为有效缺陷。作为T10收口的独立前置修复先行，仅依赖已完成T02/T03，不等待不相关的playground。新修复树`/private/tmp/oneaster-query-composite-reads-20261116`从d097创建并装独立依赖，限两复合服务及最小共享拒绝选择/回归；整体T10与最终验收仍待原依赖，不给未完成任务打勾。

T07初次`56ebd910`（父3db）52文件/54路径，4读Action与所有旧远端状态器已迁走；17文件139定向、417文件4862全单测、两模式12smoke及原Support2例各模式通过，覆盖86.07/82.08/86.76/88.48。新独立`/root/query_t07_review`137例绿、3真实consumer probe2绿1红，确认原composer在network未知后重试遇origin_denied会删原intent，再发新UUID，实际[A,A,B]；父已有但违背本轮原intent目标。新`/root/query_t07_fix1`仅修该边界和同域回归，未把来源拒绝改为创建未知或自动重放；特征设计/SPEC由根同步，待代码同合成提交。

T05初次`e307bfd7`（父6aa）42路径，两个读Action/两monitor/旧usePaymentOrder删除，官方interval及跨分页family截止/GC、失败上一页保留和100字符金额严格校验均有真实回归；54文件582定向、415文件4852单测、两模式12smoke及4项订单/historyE2E各模式通过，覆盖85.67/81.58/86.38/88.14。新独立`/root/query_t05_review`77例及4probe3绿1红：详情隐藏跨125秒后恢复，130秒仍多1GET。交新F1修复实际自动读取截止，保留manual/history late focus。原expiresAt到期1次权威刷新是既有明确业务，非非法周期，已先澄清SPEC及A17且实probe不重启周期；不以文档模糊删除既有功能。

复合读取修复`f78feed1`仅6路径，39正式例20红/19绿→39全绿、74文件798定向、419文件4906全单测及24smoke，覆盖85.78/81.78/86.31/88.24。新独立`/root/query_composite_read_review`39+2真实恢复probe全过，无重要发现；1999冻结输入无变化，root合成源码与该提交逐字一致，正在根四门禁。两初次切片、复合读作者/审查及基线证据均已复制主实施output保全。

最新无Query直接比较基线改为main `ae913f4c`：根在其他owned Next/Vitest/源码写入暂停的生产窗口，原冻结3探针实跑60/60（3.4m），152份旧产物及探针SHA无变化，环境与旧基线同Chromium156/Darwin27/arm64/1440×1000。n20 ready p50/p95：home冷152.2/247.6、返回133.2/153.0；models冷140.3/157.1、返回118.8/139.5；wallet冷147.7/187.0、返回75.1/377.2ms。wallet返回最大850.7ms保留，不筛异常或宣称来源；此场景基线spread容差797.2ms，不能据它声称微小提升。其余中位数容差依旧公式为home冷114.5/返回97.3、models两项50、wallet冷50ms；公开额外JS预算仍20480字节，不依据迁移结果调整。新原始数据和summary在`output/query-performance/main-ae913f4c/`，旧两轮保留；最终Query版60样本尚未执行。

复合读取根合成实际四门禁全过：419文件4906单测、开发/生产smoke各12，覆盖S85.78/B81.78/F86.31/L88.24、配置内门禁通过。源码/测试/配置与已复核f78完全一致，1689运行输入冻结零变化。根输出`output/query-migration/composite-read-integrated/`保全独立39+2与完整门禁/coverage；此独立前置闭合，不能据此宣称T10全量完成。工单F1和订单F1仍待独立验收。

复合读保存为`dc6ac5cc`。T07 F1 `b306a789`只2路径，create/reply正式2红6绿→8绿、18文件147定向、418文件4870全单测与24smoke、两模式Support主闭环各1通过，覆盖85.99/81.99/86.69/88.40，1712输入不变。全新`/root/query_t07_fix1_verify`原consumer3+正式及相邻31+必要权限/晚回5合计39绿，无重要发现。根无冲突合成后实际四门禁429文件4992例、两模式smoke各12，覆盖86.26/82.29/87.06/88.69，配置内门禁通过；1710运行输入不变，support源码与b306一致。同步support当前SPEC/DESIGN，原始证据保全于`t07-initial-56ebd910`、`t07-fix1-b306a789`和`t07-integrated`。T07切片完成，T05 F1继续按实际自动执行守卫核验，未放行T06。

T07合成保存`f984a63f`，源码与文档共同更新。按真实技术依赖细化T08：已实证的全站auth/query恢复proof前置T08a只依赖已完成T02，与支付命令/订单调度无代码依赖，允许在独立worktree先行；历史、video-models、manifest和完成失效的消费切片T08b仍等待T06及T08a核验，整个T08不提前完成。恢复前置使用预建`/private/tmp/oneaster-query-playground-20261116`从d097快进f984，限轻量scope/通用恢复port/auth装配及真实认证/消费者回归，不重写认证或执行状态机。

T05 F1 `233c4e56`只3路径，真正queryFn读取入口守原deadline，过期自动tick官方cancel/revert，不伪造freshness或错误；必要弱单次permit保留manual/expiry/history focus，官方promise结算/取消清理，不另造timer/DTO/Promise registry。最终10回归父6红4绿→全绿、55文件592定向、416文件4862全单测、24smoke与两模式原NOW主闭环各1过，覆盖85.70/81.61/86.40/88.15。新独立`/root/query_t05_fix1_verify`87正式+原4probe+新4边界共95绿，无重要发现，1680输入一致。根无冲突合入，shared query仅新增3官方Options，其安全实现与3db一致；首lint暴露旧void基的5个新事件回调，限两页面和本域fixture显式void包装，不改业务/断言，保留失败后重新冻结全部四门禁。T08a由新`/root/query_t08_auth_bridge`在独立playground树实施。

T05根合成实际四门禁全过：434文件5053单测、两模式smoke各12、S86.16/B82.21/F87.04/L88.60，配置内门禁通过，1720运行输入零变化。保留完整3db安全刷新与3官方类型、5处void适配后支付4文件62例过；其余订单guard/family/DTO与已审233版本一致。同步Stripe与NOWPayments当前设计，删除旧400ms/合并读Action描述；T06就绪。后续确认写的精准活跃失效必须通过同一受控读取许可越过已停止的周期守卫，不能静默取消应刷新数据，也不能重启旧周期。

T05根合成保存`01af3000`，提交后1720输入仍一致。新`/root/query_t06`在`/private/tmp/oneaster-query-commands-20261116` / `codex/tanstack-query-commands`从此版本实施，限支付执行/精准失效/恢复及本域验证，和T08a无源写重叠。T08a冻结`86b624bf`（父f984）9路径，正式3真症状红→绿、20文件191定向、432文件5009全单测与24smoke、两模式各4认证隔离/恢复专项过，覆盖86.27/82.32/87.07/88.71，2023输入不变。新只读`/root/query_t08a_review`正在核验；proof接缝已同步SPEC，T08b仍待T06及前置验收。

T08a新独立审查正式11文件90例及8个真实AuthProvider/Query交错probe全过，无有效发现，2023输入一致；核对旧Console callback跨A→B/新拒绝不会发额外restore或confirm，quiet/join的null/network不循环，公开失败→手动同owner恢复有效，正常quiet保留真实Query对象/client/epoch。根无冲突合成后四门禁437文件5070例、两模式smoke各12，覆盖86.27/82.33/87.15/88.71，配置内门禁通过，1723输入不变。auth/lib源码与86b一致，account/query仅另有已验T05三Options。原全站恢复缺口闭合；T08b与整个T08仍待T06和消费切片验收，不能将前置完成当作整体完成。

T08a根合成保存`20d1d006`。再按实际通道边界细化剩余T08：现有`/api/playground/video-models`与`/api/creation/showcase`是公开读取，locale/manifest身份与文件准备不依赖支付命令，作为T08b从已核验20d1独立先行。私有历史/详情及执行完成的wallet/analytics失效作为T08c，仍等待T06和前两片验收，整个T08不提前完成。T08b只写公开元数据及必要调用签名，T06只写billing命令，两者物理隔离且无源写重叠；T08c在公开片合入后从新版本开始，避免同Playground入口并写。

T08b由新`/root/query_t08_public_json`在playground独立树20d1实施；prepareShowcase唯一生产调用已核实位于use-creation-draft，注入现有PublicQueryClient，同域测试使用真实Provider，不改全仓装置。CMS已有最多2attempt，客户端读取禁额外transport retry避免乘法；保留单一上游预算/取消。另预建`/private/tmp/oneaster-query-history-20261116` / `codex/tanstack-query-history`并安装独立冻结依赖，仅作T08c环境准备，未派发实施。

全消费者盘点发现use-auth-site-status仍用state/running Promise管理公开站点配置，不能以auth会话例外遗漏。作为T10独立前置迁移登录/注册站点配置，依赖已核验T01/T08a，与billing命令及playground公开JSON无源写重叠；新公开GET、SSR真实时间、投影/取消/重试边界见SPEC。保留login/logout/register/restore会话命令。另核对resolveContentLanguageAction只在切语言事件中实时校验发布目标并导航，不持有远端DTO，作为一次性导航校验例外保留。最终T10继续以实际消费者清单收口，不用静态14读计数代替整个C端。

T06作者bfeefb43仅13个billing文件，56文件591定向、437文件5079全单测及24smoke、两模式支付各6例通过。全新只读/root/query_t06_review正式213与3真实Query/HTTP probe通过，无有效发现。根合成保留T08a后实际四门禁440文件5096例、两模式smoke各12，S86.29/B82.37/F87.16/L88.74，配置内门禁通过，1761个源码/测试/配置输入零漂移。钱包与订单确认事件先取消旧读再精准失效，停周期后active订单只许可一次确认读取、inactive仅stale；Core确认成功且原scope有效时，即使命令组件卸载仍可数据失效，UI晚回继续静默。创建前取消不保存意图、不create；外部HTTP/DTO/存储/幂等契约未变。作者初次/红绿/两模式及独立证据见t06-initial-bfeefb43、t06-integrated。

公开auth配置由新/root/query_auth_status在/private/tmp/oneaster-query-auth-status-20261116、codex/tanstack-query-auth-status从20d1实施，独立冻结依赖，限auth站点读取与App消费者。T08b真实CreationScreen浏览器发现根仅有私有Provider，批准由该唯一writer在语言根layout装配现有PublicQueryProvider并补真实布局用例；auth配置只消费同client，不并写layout或另造局部client。失败日志/trace保留，修装配后重新冻结完整门禁及两模式；整个T08与T10仍未验收。

T08b并发自查确认video-models其他消费者后台刷新空、错误或同ID变化时，会重推choice并卸载未决VideoPlayground。正式3个症状先红后绿；明确用户selection保存本次配置，不复制远端列表，语言/显式操作仍清理，最终源重新冻结验证。auth站点恢复专项为得到真实SSR失败证据，批准最小扩展既有auth-e2e status故障/计数控制，默认成功及既有预算不变，单worker/finally复位；不以浏览器route冒充SSR服务失败。

T08b根公共Provider装配独立保存为9addc095，恰好layout及真实装配测试2路径，源同该作者441/5108+24smoke+两模式各3通过的版本。根在独立1168验证树接入此提交后实际layout、Provider生命周期、公开包边界3文件9例全过；作为auth配置所需装配接缝供其完整合成验证。T08b其余manifest URL守卫仍待最终冻结与独立审查，不将局部接缝当整体完成，也不省略最终根集成四门禁。

全新只读/root/query_t10_inventory在独立1168树核对实际消费者，已发现导航恢复测试仍经console barrel调用旧resource，T10退役时须迁移真实Query fixture并保留两条恢复/换号断言；module-directory-contract对旧coverage glob的断言同步等效迁移。playground wallet=1仅为recovery.server GET内联分支，全部旧读取消费者退出后可删该分支；request/intent/status/result恢复入口与真实Core钱包业务服务保留。此只读盘点不是最终独立审查，最终全源版本仍按任务图验收。

T08b最终c75330d9（父9add layout、祖先20d1）25路径，最新作者四门禁441文件5111例、24smoke、两模式各3原业务过，S86.36/B82.43/F87.18/L88.80，8配置分区通过，2040输入零漂移。全新只读/root/query_t08b_review正式74+外置5探针通过，无有效发现，覆盖crypto/stream取消、逐消费者共享、实际费用消费和模型锁。根合成T06后实际四门禁444文件5137例、两模式smoke各12，S86.39/B82.47/F87.20/L88.82，配置内门禁通过，1768输入零变化。prepared manifest只在schema/身份/recipeHash及URL验证后入Query，Files留外部30s流程；模型列表用公共Query，用户choice保留执行草稿。完整红绿、原失败/trace及独立证据存t08b-initial-c75330d9、t08b-integrated。公开切片核验完成，T08c依赖就绪，整个T08仍未完成。

auth配置真实专项核实既有login/register会读取status作提交预检，ServerAction写cookie另有SSR重渲染；新测试原总数3的模型已按Next文档与HTTP阶段纠正，保留人工1BFF/1login等真实断言。独立同mode/target新SSR时间回归发现读取取消误耦合submission effect，作者最小分离后红绿；共享消费者取消清理另有红绿。全部原失败与CDP观测装置诊断保留，最终新源完整门禁/两模式仍待，不将早前5110绿当修后最终验收。

T08b根合成保存88be7e9c，提交后1768输入仍一致。预建history树从1168干净快进88be，独立依赖不变；全新/root/query_t08c_private按已核验T06/T08a/T08b契约实施私有历史/详情及确认事件精准失效，保留AI SDK/原intent/proof/二进制资源。允许必要真实组件props/测试装配与精确轻量公开入口边界更新；不并写auth站点配置或已验公开JSON。T10只读清单已转存根输出供其核对旧wallet分支/实际六文件闭包，最终全源消费者及门禁仍由T10收口。

按已核实零生产消费者细化T10a：旧console resource及其barrel导出、4个旧实现测试、两条实际导航测试fixture和等效覆盖率匹配，仅依赖已核验T02–T07退出条件，与正在迁移的playground历史/执行及auth站点配置无源写重叠，可在独立worktree先清理。沿只读盘点保留所有有效行为映射与原组合阈值，不提前改公开业务闭包或历史相关文件；全量T10仍待T08c/auth及最终组合核验，不把清理前置当整体验收。

T10a由全新/root/query_t10a_retirement在/private/tmp/oneaster-query-retirement-20261116、codex/tanstack-query-retirement从88be实施，独立锁定依赖。只改旧helper/barrel/其测试、导航10例的真实Query装配及原组合coverage/module-directory-contract，公开轻量闭包仍归T08c。下一重门禁窗口在auth最后生产专项清理后由其串行使用，T08c先进行源码/定向单测；性能窗口最终另统一冻结，不以机器争抢放宽原预算。

auth配置958f88bd作者32路径、442文件5113单测、24smoke与两模式各41认证专项过；新只读/root/query_auth_status_review正式257绿，外置4绿/2因同一离线缺陷红。离线人工读取在queryFn之前被native pause，20s仍busy，重连后自动续交原登录/注册；作为有效P2由全新/root/query_auth_status_fix1在原独立tree基于958修复，只设置本手工读取networkMode并补真实offline拒绝/挂起两模式回归，禁止改共享default/认证状态机。4正式红→绿，重连零认证、再次点击有效，最终固定runtime全验收中。原SSR/共享取消修复保留，API/凭据协议不变。

T10a最终ecb7f92f六路径，固定bun/bunx/真实worker均1.4.4，严格四门禁443文件5133例、24smoke、两模式recovery各3过。原4例按精确旧源回放绿，新导航10例/30条业务expect保留；17成员原单组合实采S96.61/B95.46/F97.12/L99.20、八配置gate匹配通过，全仓S86.36/B82.44/F87.18/L88.80。2042输入commit前后零漂移，ownedRuntime0；新/root/query_t10a_review独立核验中，尚不据作者结果记全T10完成。

T10b由根真实Node SSR审计触发：实际useCatalogPages两个独立请求各遗留300000ms原生GC timer，显式clear才归零；TanStack官方SSR指南与当前Removable源码印证有限领域gcTime覆盖默认Infinity。按SPEC统一服务端Infinity/浏览器原时长，必须在所有实际领域选项处生效，不能只改default或全局接管Query/计时器。为避免与history/auth并写同选项文件，待两者及retirement冻结集成后派全新writer完成该全源收口、真实Node SSR红绿和浏览器GC行为；最后仍须独立复核、固定runtime全门禁/两模式及60份性能对照。相关已知缺口闭合前禁止合并main。

T10a新只读/root/query_t10a_review实际10文件101例、架构/真实matcher/diff通过，入口与worker均1.4.4；2042输入一致，无有效发现。根无冲突接入后以Git整树比较确认runtime/tests/config与已审ecb完全相同（仅根docs不同），再实际7文件90定向通过；未把作者5133写为根重跑，未在当前重窗口重复build/fulltest，完整代码版本的四门禁为作者该同树结果。最终含auth/history/SSR策略的组合源仍必须由根重跑四项检查与性能，不能以此清理切片代替总验收。历史PERMISSION-VALIDATION的Nov9旧hook表述保留，当前OTHER-PAGES-PLAN更新指向Query体系。

T10a根合成保存de9451dc。auth F1最终3624f513仅3路径（父958），四正式离线red→green、443文件5117全单测、24smoke、开发/生产各43原预算专项过，固定bun/bunx/worker1.4.4，2044输入不变。全新只读/root/query_auth_status_f1_verify正式7文件91+外探9全绿，无有效发现；旧竞态/共享取消/合法登录及offline重连零认证、新点击成功都保留。根与retirement无冲突合成后实际四门禁448文件5179例、两模式smoke各12，S86.30/B82.37/F87.16/L88.74，配置内门禁通过，1775源码输入零漂移；419个worker采样均固定1.4.4。另10文件90组合定向绿，原Bun纠偏对当前完整根版本已闭合，最终含history/SSR的新源仍待一次总验收。证据auth-status-fix1、auth-status-f1-independent、auth-status-integrated。

按用户收敛测试指令，T08c复用其同源最终四门禁（449文件5161、24smoke），已经启动的development专项自然结束；production仅保留history/detail/403/复用、video原任务恢复、text完整上下文恢复及billing续作4个核心代表。不重跑无新变更的完整5文件两模式，也不为每行修正重复全量；后续SSR只必要红绿/只读复核，完整集成四门禁与固定性能对照各一轮。

T08c最终f696ad6c（父88be）64路径，private infinite/detail Query、拒绝/恢复、确认精准失效、旧wallet读取/分支退出完成。最后完整门禁449文件5161例与24smoke、S86.45/B82.53/F87.28/L88.88；其后receipt去重仅接受成功回执的2处runtime及必要fixture/E2E契约修正，3文件15定向、tsc/typeaware lint通过，未冒称最终差异又跑全四项。浏览器dev原35过/2旧wallet等待失败，改等真实终态并断言零discard后仅补2过；prod核心4过，原预算/worker1/0retry。2055输入posthook零漂移、runtime/listener0。根无冲突候选合成供全源SSR策略使用，独立/root/query_t08c_review并行只读，未放行整体T08/T10；最终唯一全源门禁包含最后差异。源与门禁精确差异见source-vs-full-gates.json。

T08c根候选保存f1c838cb。新独立/root/query_t08c_review对需求/结构两遍无有效发现，只必要公开边界1文件3例补验，未重复全套；f696的2055指纹保持。域迁移完成，全源最后receipt差异仍纳最终门禁。当前客户端工程参数据源码对齐：公开catalog含报价为30s/5m，history/detail实际为15s/5m（初始方案30s新鲜度未作为固定SLA；保持已验实现并单列，不声称其性能提升），bootstrap5m/5m。SSR策略由新/root/query_t10b_ssr在/private/tmp/oneaster-query-ssr-20261116、codex/tanstack-query-ssr从f1c快进开始，只统一实际GC选项；其冻结后由根在同树跑唯一最终四门禁，避免双跑。原main及origin/main最新fetch均ae913f4c、主工作区clean，无外部新代码差异。
