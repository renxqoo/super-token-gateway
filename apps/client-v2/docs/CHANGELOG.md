# OneAster development log

以下为迁移前的历史设计和验证记录，当前运行方式见 README，当前架构见 architecture/DESIGN.md。

## 2026-11-02 Docker + Caddy 单一发布产物

移除 PM2、Nginx、bridge Compose 与 standalone 备用发布包及其入口。根 Dockerfile 是唯一应用镜像模板，Linux 验证容器完成源码门禁后导出同一快照中的构建和部署工具，只生成 Docker 离线包及 SHA-256。CI 与本机共用 `deploy:release`；CI 补充剩余浏览器回归后上传该包，服务器不重新构建。保留传输和复制校验、镜像身份、部署锁、健康、巡检及失败回滚，既有 Docker 发布目录和元数据仍支持回滚。

产物、损坏摘要、中断清理、混合构建 ID、最终镜像健康失败、CI 冒烟排除和失败 trace 保存均有回归。CI 精确排除已执行的 12 项冒烟，保留 402 项其余用例；容器清理前保存失败 trace，复制失败不掩盖原始错误。生产冒烟曾匹配到 React 隐藏流式片段内的同名标题 ID，trace 确认后改用唯一可访问标题定位，保留内容、可见性及无伪造数据断言，修复后完整门禁通过，独立审查无剩余发现。

最终 lint、typecheck、build、test 通过：357 个测试文件、4406 个单测，开发与生产各 12 项冒烟。实际覆盖率 statements 91.57%、branches 87.66%、functions 91.39%、lines 93.82%，配置匹配范围内门禁通过。验证期间四个需保留的 Docker 测试文件出现意外删除，已按本次审查快照恢复；最终完整测试包含其 78 项回归，未再次出现缺失，删除来源未确认。

实际执行完整 Linux `deploy:release`，生成 `oneaster-client-docker-only-20261102-01.docker.tar.gz` 及摘要；该次 Linux 验证为 356 文件、4404 单测及开发和生产各 12 项冒烟，最终镜像、缺配置、匿名路由、静态资源和离线包摘要校验通过。包内仅有镜像、元数据及 Docker/Caddy 部署文件，测试容器已清理。此后收尾仅调整 CI 失败取证、回归选择和测试，镜像运行代码与包内部署工具不变。GitHub Actions 的 402 项剩余回归只核对了用例选择，未触发远端执行；未提交、推送或部署。

## 2026-11-02 发布验证精简

工具链由包配置、固定下载摘要和 Docker 镜像管理，删除发布、模板、健康及运维命令中的重复精确版本比较；运行时元数据保留格式和平台校验。生产浏览器场景共用一次测试构建，保留故障场景隔离，移除测试结束后的生产重建。最终镜像验证在缺配置场景结束后释放端口，并核对实际被测容器状态；部署配置支持运行时切换和可为空的 Core 服务令牌。保留四项质量检查、产物摘要、镜像身份、健康门禁和失败回滚。

回归先取得配置拒绝、版本误阻断、端口冲突、退出实例假通过和重复构建的失败证据，再确认修复后通过。lint、typecheck、build、test 全部通过：354 个测试文件、4410 个单测，开发和生产各 12 个浏览器冒烟。实际覆盖率 statements 91.57%、branches 87.66%、functions 91.39%、lines 93.82%，配置匹配范围内门禁通过。独立只读审查无阻断发现。

本地 Docker 使用已有 `20261101-003` 运行镜像和只读挂载的当前验证源码，隔离上游、缺配置启动、完整配置容器健康、匿名路由及静态资源检查通过，测试容器已清理。未重新生成完整 Linux 发布包，未提交、推送或部署。

## 2026-11-02 认证入口与流式模块体积

认证公共入口不再导出页面和账号菜单，实际路由改用显式公共入口；Studio 仅在发送时读取官方 SDK 流式模块，读取失败保留原有错误与手动重试，取消不会触发迟到生成请求。保留现有 UI、交互、会话及存储，图表代码未改动。

42 路由对照中，模型详情已知同步源 JS 压缩归因净减约 35.3 KiB，全站全部 JS 归因增加约 3.0 KiB；这些构建指标不代表冷启动传输。四项门禁通过：352 文件、4390 单测，开发与生产各 12 项冒烟。实际覆盖率 S91.57%、B87.66%、F91.39%、L93.82%，配置匹配范围内门禁通过。新增流式浏览器回归在开发与生产各 2 项通过，独立审查无发现。

扩大定向生产回归 54 通过、9 失败；其中 8 项在隔离原 main 基线复现，剩余控制台布局用例在本次代码连续 3 次复测通过，首次失败根因未确认。首页脚本预算在原基线已超限，本次减少 622 字节后仍未达标，未调整预算或相关 UI。详细指标、覆盖范围与未解决检查见[验收记录](features/auth-stream-loading/VALIDATION.md)。

## 2026-11-02 llms.txt 后续内容配置约定

用户明确 `/llms.txt` 后续在 new-cms 中配置。接入目标是由 CMS 管理并发布正文，客户端保留根路径的 GET/HEAD 纯文本访问入口，消费已发布内容。

当前客户端同步的公开契约尚未定义 llms.txt 专用字段或端点，现有实现仍从 CMS 已发布站点、文档和模型索引生成内容。待 CMS 契约落地后按实际定义接入，并移除客户端对应的内容拼装逻辑，不保留双来源或本地正文兜底。本条只记录后续安排，未新增接口或切换运行时行为。

## 2026-11-02 首页报价等待与首屏依赖

首页将真实 Core 报价流式输出到模型推荐区，Header 和标题不再等待报价；保留真实价格、失败反馈和无脚本完整价格入口。认证会话使用明确公共入口，CMS 首页文案投影在服务端组装，价格和能力浮层仅延迟读取内容模块，保留原触发按钮、悬停、固定和键盘焦点行为。修复独立审查发现的悬停后重试焦点问题。

四项门禁通过：350 个文件、4371 个单测，开发和生产各 11 项冒烟，32 项定向浏览器验证通过。实际覆盖率 statements 91.98%、branches 87.95%、functions 91.94%、lines 94.21%，配置匹配范围内门禁通过。桌面、移动和 RTL 稳定首屏截图像素差为 0，关键节点几何与字体一致。

相同本地生产装置下，包含运行时预载的首批 JS 压缩正文 318061 → 295282 字节，减少约 7.2%；其中现有门禁统计的 script 发起部分为 310242 → 286420 字节。额外 2400ms 报价延迟时 TTFB 2434.2 → 35.2ms。三次固定慢网 LCP 中位数 2616 → 2588ms，改善仅 28ms，尚未达到一秒目标；流式到达后仍观察到 LCP 候选晚更新。未推送或部署，详细证据与限制见 [验收记录](features/home-performance/VALIDATION.md)。

## 2026-11-01 首页首屏脚本与字体缓存

Inter 子集交由 `next/font/local` 输出内容哈希资源，根布局预加载 Latin，扩展字符按需加载，使用一年 immutable 缓存；移除 Header 对旧字体地址的预加载。保留原字体文件、Unicode 范围、100–900 可变字重、字形度量和系统回退。

模型目录分页及 Zod 响应校验在用户请求下一页时加载；15 秒期限覆盖模块下载和数据读取，保留失败重试、卸载取消和校验。兼容缺少 `Promise.withResolvers` 的浏览器。首页布局、动画、交互、报价和内容新鲜度保持原有语义。当前约束见 [公开页面性能](architecture/public-page-performance.md)。

字体无版本地址与首屏脚本超预算的回归先失败后通过；独立审查指出的浏览器兼容问题也取得失败证据并修复。补充脚本 503、下载超时后重试和无迟到请求回归，目录用例只统计 main 内卡片，避免异步 Footer 列表污染。布局单测模拟 Next 字体的编译边界，字体内容和缓存继续由生产浏览器验证。

最终 lint、typecheck、build、test 通过；346 个文件、4354 个单测，开发与生产各 11 个冒烟，21 项定向浏览器用例通过。实际覆盖率 statements 91.94%、branches 87.91%、functions 91.88%、lines 94.17%，配置匹配范围内门禁通过，无未处理的独立审查发现。

相同隔离 CMS/Core 与本地生产环境各三次对照，首屏同源脚本压缩正文 343148 → 310242 字节，减少 9.6%；移动 Lighthouse 中位数 84 → 85、模拟 LCP 4.45 → 4.30 秒。桌面、390px 窄屏和 RTL 的六个关键节点几何与字体计算值一致，截图变化像素均为 0。评分变化较小，不能据此声称移动首屏已达良好水平；未推送或部署，线上收益需发布后复测。

## 2026-11-01 Node.js 26.13.0 发布运行时

构建验证工具链、standalone 发布契约、Docker 运行时和 PM2 前置检查统一使用 Node.js 26.13.0，Linux 官方成品固定 SHA-256 并安装 `libatomic1`。Docker 主机工具按每份发布元数据校验实际 Node 版本，使已有产物仍可用于升级失败恢复与回滚；应用入口和 Bun 1.4.4 保持不变。

验证：三个跨版本升级、恢复和回滚用例取得失败后通过证据，相关部署测试共 66 项通过；独立审查发现的 PM2 旧元数据回滚问题已修复，无未解决发现。Linux 发布容器内 lint、typecheck、build、test 全部通过，346 个文件、4361 个单测，开发和生产各 11 个浏览器冒烟通过；standalone 与最终镜像的隔离上游验证通过。实际覆盖率 statements 91.93%、branches 87.90%、functions 91.87%、lines 94.16%，配置匹配范围内门禁通过。

已安装生产版本 `20261101-003`，实际进程为 `bun server.js`，Bun 1.4.4，镜像 Node 26.13.0；上一版 `20261030-006-fast` 保留供回滚。容器、回环及 HTTPS 健康门禁通过，巡检 timer 为 enabled/active，旧应用持续 healthy。公网首页、模型、文档、登录、中文页面、健康接口、sitemap 索引与一个分片、两份字体及 www 跳转共 13 项 HTTP 验收通过。部署技能同步记录当前 CMS 已部署及首页标题来自发布内容的事实。

## 2026-11-01 公开页面性能与抓取修复

修复 sitemap 导出请求与 CMS `bucket` 参数不一致导致的 503、模型卡片的列表语义、能力按钮的可访问名称和首页说明文字对比度；保留已有 hydration 修复。页面、语言选项、轮播和 sitemap 的语言标签使用 CMS `htmlLang`，地址继续使用语言代码，包括 `/cn`。字体按字符集拆分，别名查询在 CMS 就绪后与其他数据并行。公开 HTTP 导出继续验证 NDJSON 完整性、摘要、分桶及译文；测试上游同步拒绝未定义的字段。性能使用相同发布数据与生产构建做前后对照，保留首页布局、Inter 字体、动画和交互。无持久化、账户接口或生产配置变更。

价格区和 Footer 模型目录独立渐进输出，首屏不等待完整目录。完整价格沿用同一服务端读取与表格组件；无脚本访问使用 `?pricing=full#pricing` 完整输出模式，canonical 保持语言首页。增加固定 2 秒目录延迟、首屏和无脚本真实价格回归；所有待加载状态只提供 CMS 加载标签与真实目录入口。

真实 CMS 浏览器复核发现分类计数仍通过 next-intl 的路由语言格式化，阿拉伯语浏览器访问 `/cn/models` 会再次触发 #418；该计数同步使用 CMS `htmlLang`，新增三个格式语言的失败后通过回归与阿拉伯语浏览器首次加载、刷新验证。Header 预加载常用字体子集并提高品牌标识的请求优先级。

最终验证使用仓库现有 Bun 1.4.4：lint、typecheck、build、test 全部通过；346 个文件、4353 个单测，开发和生产各 11 个冒烟，49 个定向浏览器回归通过。实际覆盖率 statements 91.93%、branches 87.90%、functions 91.87%、lines 94.16%，配置匹配范围内门禁通过。真实 CMS 的 16 个 sitemap 分片均返回可解析的 200 XML；三种 User-Agent 的 9 次请求为 200，三种浏览器语言的 9 页无 #418 或崩溃。独立审查无未解决发现。

相同本地生产环境各三次对照，移动 Lighthouse 性能中位数 75 → 84、模拟 LCP 5.80 → 4.35 秒，最终 SEO、可访问性、最佳实践与 Agentic Browsing 均为 100。额外实际限速 150 ms、1.6 Mbps、4 倍 CPU 的移动浏览器 FCP 中位 1.84 秒、LCP 中位 3.03 秒；尚未达到稳定秒开，不能据此宣称高可用 SLA。未推送或部署，生产结果需发布后重新测量。

## 2026-10-31 中文首页 hydration

线上 `/cn` 在中文、法文及阿拉伯文浏览器复现 React #418：首页价格表把路由代码 `cn` 传给 `Intl`，服务端回退为英文 `1M`，中文浏览器回退为 `100万`。首页共用的模型价格、规格和能力数量改用 CMS 发布的 `htmlLang` 格式化，路由和内容请求继续使用原语言代码。新增不同格式语言的回归及浏览器首次加载、刷新验证；不修改首页视觉、HTTP 契约、持久化或生产配置。

验证：新增 3 个格式语言用例先失败后通过；lint、typecheck、build、test 均通过。344 个文件的 4337 个单测、开发和生产各 9 个冒烟、开发 3 个及生产 5 个定向浏览器回归通过。实际覆盖率 statements 91.86%、branches 87.85%、functions 91.73%、lines 94.10%，配置匹配范围内门禁通过。初次完整测试在恢复构建产物时遇到 ENOTEMPTY，独立构建及完整测试重跑通过。独立审查已完成；截图中浏览器原生错误码 10 的崩溃未复现，未推送或部署。

## 2026-10-30 多语言密码提示统一

将 12 种语言的密码规则提示统一为简短输入指令，保持至少六位、非纯数字的含义。现有 CMS 启用语言逐项同步并核对公开接口和页面；同时补齐当前 cn 中文记录，避免只更新保留的 zh 记录。校验规则、语言配置及其他消息保持不变。

## 2026-10-30 网站表单提示语气

参考常见表单的简短输入指令，将中文密码规则提示调整为“请输入至少 6 位的非纯数字密码”，同步繁体中文资源与现有验证断言；实际 CMS 中文消息已更新并核对当前页面响应，密码校验规则保持不变。

## 2026-10-30 认证提示措辞调整

将简体中文密码规则提示调整为“密码至少包含 6 个字符，且不能仅由数字组成。”，同步繁体中文配套文案、当前消息资源和浏览器断言。通过 CMS 官方 CLI 单独更新实际中文 auth v10 文档的对应消息，不更改校验规则。

## 2026-10-30 认证文案实际数据同步

修复页面继续读取 CMS 旧八字符提示的问题。通过官方 CLI 更新现有英、中、阿拉伯、德、法五语 auth v10 文档的三条规则文案，保存后逐语验证公开 interface 及当前本地页面响应，确认六位简明提示已生效；仅修改现有消息，未调用独立发布接口或部署代码。

## 2026-10-30 注册密码与认证错误反馈

按当前 Core `validNewPassword` 对齐注册密码：至少 6 个 Unicode 码点、最多 128 个 UTF-8 字节且不能为纯数字，保留既有账户的登录规则。初始页面不显示规则说明；校验失败后具体字段错误与接口失败持续显示在表单内，保留输入、错误字段定位与修正后的反馈。使用现有 CMS 消息键，文案交接稿见 [当前消息交接](contracts/ui-message-handoff.md)；本地验证资源不作为产品运行时回退，未发布 CMS、推送或部署。

## 2026-10-26 注册校验收紧

将正在合入的注册规则对齐后端 `b8356a3` 契约：注册用户名规范化为小写并满足 `^[a-z0-9][a-z0-9_.-]{2,63}$`，密码 15–128 UTF-8 字节；登录校验保持不变。注册字段错误在 Payload 详细文案发布前使用通用字段提示，字段与接口错误统一走 Toast，不在输入框下方重复显示。同步更新隔离上游替身、浏览器回归与文档。

## 2026-10-23 主线账号隔离回归

主线完整 CI 的账号隔离用例在延迟读取浏览器响应正文时触发 `Network.getResponseBody` 资源不可用，尚未执行身份隔离断言。该用例改为在页面与 Key 就绪后，沿用页面已验证的账号与 issuer 请求头，通过同一浏览器上下文的本人资源请求读取当前 ownerId，并明确检查 HTTP 200；伪造 issuer 返回 409、退出后的本地草稿清理与跨账号隔离断言完整保留。

修复前证据为 CI 39939666206：3022 个单测、219 个浏览器用例通过，1 项因响应正文句柄失效失败、7 项依赖用例未运行。修复后 Bun 1.4.3 的 lint、typecheck、build、test 全部通过，3022 个单测与开发／生产各 3 个冒烟通过；目标账号隔离用例在单 worker 下连续 12 次通过。实际 statements 93.13%、branches 91.73%、functions 91.85%、lines 95.25%，配置匹配范围内覆盖率门禁通过。

## 2026-10-23 认证输入与 Toast

登录注册的输入校验、接口和安全验证失败统一使用具体 Toast；移除输入框下方及表单底部错误文字，保留错误状态和焦点定位。修复关闭服务端字段错误提示后原样重提没有反馈的问题，重提保留原始业务错误文案。验证码邮箱使用共享校验，避免浏览器额外约束产生静默拦截。

普通用户名支持邮箱形式与可见 Unicode，Core 小写后最多 64 UTF-8 字节；前端和 BFF 保留最多 64 个 Unicode 码点的有界预检，防止大小写收缩时误拒有效用户名，上游账号响应仍严格限制 64 字节。拒绝控制、格式、内部空白和不可见填充字符。普通密码至少 8 个 Unicode 码点、最多 128 UTF-8 字节，无字符组合要求；后端管理开通、初始化及管理员密码门槛保持原规则。

前端 Bun 1.4.3 的 lint、typecheck、build、test 全部通过；220 个测试文件、3022 个用例通过，全仓 statements 93.13%、branches 91.73%、functions 91.85%、lines 95.25%，配置匹配范围内覆盖率门禁通过。开发与生产冒烟各 3 项、认证浏览器回归 19 项通过，包含中文窄屏和 RTL Toast。重复提交、不可见字符和 Unicode 规范化预检均先取得修复前失败证据。

后端基于 b8356a3 的隔离工作树已完成实现：39 个顶层测试、271 个子测试及 go vet 通过；整体 statements 76.2%、Core 78.2%，未生成 branches/functions/lines 指标。额外验证 İ × 64 注册后原输入登录成功，Ⱥ × 32 规范化后超限拒绝；91 项 API 契约、格式和 diff 检查通过。已生成本地二进制，尚未验证正式发布镜像。

修复预览在独立 4188 端口，4187 由并行整合实例使用。产品文案仍来自 Payload；[当前消息交接](contracts/ui-message-handoff.md) 仅用于待发布内容和隔离测试，无本地运行时回退。Core 规则和 CMS 文案均未发布；仅本地提交，未创建真实账号、推送或部署。

## 2026-10-23 密码注册与本地预览对齐

本地 4187 原先由另一工作区提供页面，其中注册仍固定关闭；已在该预览的 fa1145a 基线上合入密码注册修复，并切换 4187 到独立的注册预览工作区。保留原有预览环境和会话密钥；真实状态读取已返回注册开关开启。浏览器已验证字段和创建按钮可操作，空表单触发字段校验并聚焦用户名。未创建线上账号，也未提交或推送代码。

使用 Bun 1.4.3：lint、typecheck、build、test 通过；Vitest 220 个文件、2999 个用例通过。实际 statements 93.12%、branches 91.72%、functions 91.84%、lines 95.23%，配置匹配范围内覆盖率门禁通过。开发与生产冒烟各 3 个用例通过；注册成功、重复账号和登录恢复三个定向浏览器用例通过。

字段校验遵循 Core：用户名 3–64 个指定 ASCII 字符且不能为邮箱，密码 15–128 UTF-8 字节。当前通用字段提示不足以解释输入错误；已准备 [当前消息交接](contracts/ui-message-handoff.md)，尚未写入或发布 CMS。该草稿不改变消息结构或认证规则；详细提示须与前端消息键切换同步发布，不能用本地消息资源替代 Payload。

## 2026-10-23 Core 密码注册接入

修复注册页面因旧认证配置报错，以及 Core 已开放密码注册时前端仍拒绝状态、注册方法直接返回 unsupported 的问题。统一 API 与可信认证 Origin 使用 `https://api.oneaster.ai`，本地忽略配置中的旧 `NEW_API_URL` 已替换；代理凭据和会话密钥不入库。

按已核实的 Core 0.18.0 契约接入公开密码注册：提交规范用户名和原始密码、验证 HTTP 201 与十进制账号 ID、注册成功后返回登录；注册和登录均携带受信代理身份。注册输入同步为用户名 3–64 个指定 ASCII 字符、密码 15–128 UTF-8 字节；保留既有账号登录校验。字段错误使用 Payload 已有通用文案，避免显示旧版长度规则。邮箱链接注册未接入。当前方案见 [密码注册](features/auth-bff/PASSWORD-REGISTRATION.md)。

修复前，新增两个回归分别因状态 invalid-response 和注册 unsupported 失败；修复后通过。新增 40 个注册服务用例覆盖能力开关、异常状态、字段与字节边界、可信头、非法 ID、重复账号、限流及无重试。浏览器验证成功注册、返回登录、无自动会话、手动登录，以及重复账号保留输入。

使用 Bun 1.4.3：lint、typecheck、build、test 全部通过；Vitest 177 个文件、2489 个用例通过。全仓实际 statements 92.97%、branches 91.49%、functions 91.38%、lines 95.15%；配置匹配范围内覆盖率门禁通过。开发与生产冒烟各 3 个用例通过；定向认证与键盘焦点生产浏览器回归 33 个通过，包含窄屏中文、阿拉伯语及 RTL。单元与浏览器验证使用隔离上游；线上只读取状态和健康接口，未创建真实账号、付费调用或发布代码。沙箱内构建停滞后停止了本次构建进程，在允许本机通信的环境重跑并通过。

## 2026-10-22 操作反馈统一

全站临时反馈统一采用 shadcn Base UI Toast，提供 success、error、warning 图标与颜色；字段校验、会话恢复、空态和订单完成结果页保持持续展示。根 Toaster 支持跨页导航、自动消失、手动关闭、重复通知、多语言及 RTL。当前规则见 [操作反馈](architecture/NOTIFICATIONS.md)。

修复前回归证据：注册成功仍位于页面横幅；控制台 8 个用例因反馈未进入 Toast 失败；关闭和乱序复制 3 个用例出现迟到或重复 Toast；认证取消与开发日志配置 4 个用例失败。浏览器重放原单行 Toast 布局时，高度为 78px，超过 64px 回归上限；修复后截图实际为 384×58px。

关闭 Next 开发模式的 Server Function 参数日志，防止认证凭据写入开发终端。请求代次、页面卸载与密钥弹窗关闭后，过期异步反馈不再显示。

验证：lint、typecheck、build、test 均通过。Vitest 118 个文件、1180 个用例通过；全仓实际 statements 92.52%、branches 88.53%、functions 90.02%、lines 94.40%，配置匹配范围内的覆盖率门禁通过。浏览器开发/生产冒烟各 2 个用例通过；定向生产回归 35 个、开发回归 4 个通过，包含 320px 中文/阿拉伯语与桌面 RTL。测试使用本地上游替身，未创建真实账号或发起付费调用；未提交或推送。


# Homepage refinement

Status: finalized before this revision. Scope: medium (existing layout restoration, English copy, responsive refinement).

## User decisions

- Restore the original committed visual composition: broad headline, spotlight and sparkle, pill API entry, three capability cards with product illustrations, layered panels and restrained motion. The rejected full-width dashboard composition is not the baseline.
- Keep the black/white/gray palette. Refine typography, layout and consistent spacing rather than replace the layout.
- Replace customer-facing copy with concise natural English appropriate for an international AI API platform.
- Docs and models remain independent pages; detailed secondary-page design is deferred.

## Implementation

- Restore only the original index/styles composition from HEAD, then apply explicit copy and spacing refinements. Preserve current independent page behavior and local font assets.
- Retain carousel, title hover, pill border and usage animation. Reflow narrow cards instead of shrinking their essential text.
- Reuse the original local console/playground demos, translated into English. No real credentials, requests, account balance or health monitoring.
- Keep a shared Inter font, grayscale tokens and an 8px spacing rhythm. Display 128K requests for the old 12.8万 count.
- Serve docs.html/models.html as real independent pages. Generate fully inlined offline versions so standalone links work under file:// too.

## Verification set before changes

- JS/CSS syntax, ESLint zero warnings/errors, HTML validation, production build, existing 14 semantic tests.
- Desktop 1440/1920 and mobile 390/320: original composition retained; readable unscaled card text, no overflow or orphan punctuation.
- Carousel arrows/pause, reduced motion, translated demo actions, docs/catalog links, catalog detail-to-doc selected model and code-copy tabs.
- Direct independent page load and offline build navigation; explicit sample labeling; browser console errors.
- Independent read-only review of the resulting diff.

## Acceptance

- [x] Original visual identity restored with English copy.
- [x] Consistent monochrome font/spacing and narrow-screen reflow.
- [x] Independent pages and existing demos work.
- [x] Checks and review complete with results recorded.

## Verification results
- JS/CSS syntax, ESLint (0 warnings/errors), HTML validation and production build passed.
- 14/14 semantic tests passed; examples.js and preview-data.js have 100% line/function/branch coverage. This does not represent DOM/UI coverage.
- Browser widths 320/390/768/1440/1920 checked: no horizontal document overflow; card copy is 14px on mobile, 13px on desktop, with no card transform scaling.
- Browser checked carousel navigation/pause, local model switching and matching sample response/cost, independent docs entry, and Claude catalog detail to Claude documentation. Browser error log empty.
- All three offline pages have embedded fonts and parseable inline JS. Navigation rewriting checked statically; file:// behavior was not separately browser-tested.
- Independent review found stale secondary-page anchors from the rejected layout; header/footer replaced and remaining docs-sidebar link changed to the functional local console action. Source and generated files have no retired #workspace/#teams/#platform links.
- Review images: previews/english-desktop.jpg and previews/english-mobile.jpg.


# Colored product illustration homepage preview

Status: implemented and technically verified; user visual approval is pending before merge. Scope: medium; presentation and responsive carousel geometry only.

## Contract
- Preserve homepage routes, independent docs/model pages, copy controls, local preview dialogs and existing model/code samples.
- No live provider, console or service-status API is introduced. Demonstration metrics remain explicitly sample data; status must not claim live operational monitoring.
- Keep carousel previous/next, keyboard focus and reduced-motion support. Existing initialization/destruction stays idempotent.
- User decision: only the two directional arrows appear below the cards; there is no pause control. Automatic rotation retains its focus, dialog and visibility handling.
- Carousel controls have a 32px gap between the two buttons and a 28px top margin at every breakpoint, increasing the respective spacing by 16px and 8px.
- User decision: the hero subtitle uses 24px on large desktop, 22px at 900–1279px, 21px at 768–899px and 19px below 768px, a 4px increase at each breakpoint.
- User decision: increase the card row's actual left and right whitespace by 24px each at every breakpoint, including wide screens where card width is capped. Shrink the visible row by 48px and keep it centered. Small-screen illustrations scale within the narrower cards.
- Verified the 24px increment at 2560, 1920, 1440, 1280, 1024, 768, 390 and 320px. No horizontal page overflow; the 320px routing description has 29px clearance above its CTA, and the other two cards have 55px. Only the two arrow buttons remain.

## Scope and user decisions
- User-approved reference: `exec-74c7db8f-9f61-40f5-a9b7-19ad64cf59d1.png`, explicitly selected instead of the newer single-line restrained mockup.
- Reproduce its bold English hero, white/gray surfaces and black buttons, colored model identity marks, blue/violet/amber key icons, blue/violet usage charts, layered product panels, provider strip, and compact dark Quickstart. Later user refinement: show the hero title on one line when space permits and wrap naturally on smaller screens, replacing the reference's forced two-line title.
- Build in a new managed worktree and `codex/homepage-color-preview`. The user reviews before any merge; do not merge or push.
- Existing uncommitted English/independent-page work is copied into this branch as a preserved baseline. Original working directory remains unchanged.
- Secondary page redesign, backend integration, actual health checks and real authentication remain outside this visual revision and retain their existing local demo behavior.

## Modules and implementation
- `index.html`: homepage-only classes, naturally wrapping title, product illustration details and compact Quickstart structure.
- `homepage-preview.css`: scoped homepage visual rules; existing shared secondary-page styles remain intact.
- User refinement: initially add 48px above the API entry bar (24px to 72px), then reduce by 8px to the final 64px at desktop, tablet and mobile widths.
- User refinement: add 68px between the API entry bar and feature-card carousel, increasing the section gap from 36px to 104px across screen sizes.
- User refinement: reduce the responsive hero title by 4px at every screen size and join the two phrases as “Leading AI models, one simple API.”; retain natural wrapping and matching accessible/page titles.
- User refinement: set only the hero title hover text to #faf9f5 and increase hero top padding by 16px at every breakpoint (82px desktop, 70px tablet, 62px mobile).
- User refinement: add 60px above the model-provider strip (30px to 90px desktop/tablet; 28px to 88px mobile) and remove the divider above Quickstart.
- User refinement: raise sample labels above the rising line and tilt the analytics group by -2 degrees with gentler backing-card angles.
- User refinement: match the supplied analytics close-up with smooth blue/violet curves, fixed selected points and dotted guides, 12.4K/$4.32 labels, full-size 128K, and proportionate layered panels.
- `routing-illustration.js`: measure hub/model node anchors on resize and clone creation so all three connectors meet their intended edges.
- `carousel.js`: responsive visible count and dimensions, keeping the existing motion/controller lifecycle.
- `assets/brands/`: local model identity SVG assets, incorporated into standalone builds.
- Build/check include the new stylesheet and assets; compiled/standalone output is regenerated.

## Motion and resource budget
- Reuse existing routing, usage and border animations. No extra perpetual JavaScript frame loop or network request.
- Route/key decorative motion is CSS only and disabled by reduced-motion preference. Carousel keeps its existing bounded timer lifecycle.

## Verification plan
- Run syntax/CSS check, zero-warning lint/HTML validation, build and existing meaningful unit tests. Preserve coverage thresholds.
- Browser review at 1440/1366, 1024, 768, 390 and 320 pixels: no horizontal document overflow; cards never overlap their text and illustrations; clear hero hierarchy.
- Mobile card height is 568px, with a 298px copy area. Cards below 260px wide use 20px headings and 12px body text to keep descriptions clear of their CTA. Routing and key illustrations scale as complete units within the narrower card.
- Desktop at 1280+ shows all three cards; tablet/mobile retain usable previous/next browsing. Keyboard focus only reaches visible cards after movement/resizing; reduced motion and focus/dialog/visibility suspension remain available.
- Exercise navigation to docs/models, endpoint/code copy, language switch, all three feature demos and modal close. Check built and standalone pages resolve local assets and internal links.
- Independent adversarial diff review after machine checks; address confirmed issues before committing.

## Acceptance
- [x] Approved reference and layout implemented at desktop size.
- [x] Mobile/tablet composition and interactions verified.
- [x] Local assets and standalone build verified.
- [x] Existing route/demo behavior preserved.
- [x] Check/lint/build/tests and coverage reported honestly.
- [x] Independent review findings resolved.
- [x] Main branch commit remains unchanged; original working-copy contents are preserved in the baseline commit; no merge performed.

## Verification results
- Check, ESLint (zero warnings/errors), HTML validation and production build pass.
- 14/14 unit tests pass. examples.js and preview-data.js have 100% statement/line, branch and function coverage; these figures do not describe DOM/UI coverage. Existing tests are unchanged and none were skipped.
- Browser widths 320, 390, 768, 1024, 1280, 1366, 1440 and 1920 checked across this revision; no horizontal document overflow. Narrow card copy/CTA and key panel clipping were corrected.
- Original routing diagram now measures real node anchors; desktop/mobile connector endpoints checked. Right illustration inset is 24px.
- Hero refinement: removed the hard line break, expanded its available width and reduced responsive title sizes by 4px, with a 76px maximum. The final title is “Leading AI models, one simple API.” Natural wrapping uses balanced lines. Verified a single line at 1024/1280/1440 and wrapping at 768/767/390/320; no horizontal overflow. The 767/768 font size remains 52px on both sides of the breakpoint. Visible, accessible and page titles agree; syntax/CSS checks, zero-warning lint/HTML validation and build pass.
- API entry-bar spacing refinement: verified top margin is 64px at 1440/768/390/320 after the latest 8px reduction from 72px. The bar stays within the viewport with no horizontal overflow. Syntax/CSS checks, zero-warning lint/HTML validation and production build pass after the hero refinements; no JavaScript behavior changed.
- Feature-card spacing refinement: computed section gap is 104px at 1440/1024/768/390/320, exactly 68px more than before. After entrance motion settles, measured desktop/mobile spacing is 104px. No horizontal overflow; CSS checks and build pass.
- Hero top/hover refinement: verified 82px/70px/62px top padding at 1440/768/390, each 16px above its previous value. Desktop title top is at y=158px and header bottom at y=76px, an 82px gap. Pointer hover activates correctly and its text computes to rgb(250, 249, 245), matching #faf9f5; no horizontal overflow. Syntax/CSS checks, zero-warning lint/HTML validation and build pass. Hover screenshot: previews/hero-hover.jpg.
- Provider-strip refinement: verified 90px top margin at 1440/1024/768 and 88px at 390/320, adding 60px at each breakpoint. The Quickstart top border computes to 0px at all five widths; no horizontal overflow. Syntax/CSS checks, zero-warning lint/HTML validation and build pass.
- Analytics panel matches the supplied 230×194 geometry when at maximum desktop size and scales proportionately. Fixed 12.4K/$4.32 labels are raised clear of the curves; the panel rotates -2deg with lighter backing-card angles. Mobile body and backing layers remain inside the 568px card.
- Verified carousel arrows, moving/resizing between one/two/three cards, visible-card focus attributes, all three feature dialogs, Python code tab and copy, mobile menu, and independent model/docs navigation.
- Reduced-motion branches inspected statically; system media preference was not emulated during browser testing.
- All three standalone builds have embedded local font/brand assets and parseable inline JavaScript. HTTP standalone page loads with all images complete and no browser errors; file:// was not separately browser-tested.
- Independent read-only review identified the enlarged analytics panel clipping at tablet width; fixed by limiting desktop width to 230px. No remaining confirmed review findings.
- Original working-copy snapshot: 66 files verified byte-for-byte in baseline commit 9f65c98. Main remains at 9867dd7; it was found clean during verification, and this implementation does not write back into it.
- Review screenshots: previews/homepage-color-desktop.jpg, previews/homepage-color-mobile.jpg, previews/usage-detail.jpg.
- Preview service: http://127.0.0.1:4188/ from this worktree. No push or merge performed.


# Animated title eyes

Status: implemented and verified. Scope: small, presentational enhancement.

## Contract
- User decision: reproduce the animated eyes on https://skillhub.cn/ and place them in the homepage title.
- The eyes sit above the comma in “Leading AI models, one simple API.” The word and punctuation stay together when the title wraps.
- User decision: the title has no star ornament; the eyes are its only decorative illustration.
- Use the reference SVG geometry: 50 × 32 viewBox, two 18.67 × 23.44 rounded outlines, 1.5px black strokes and two independently moving pupils.
- Preserve the four original motion tracks, 4-second cycle and cubic-bezier(.4, 0, .2, 1) easing. The entry fades and rises 24px over 500ms after 650ms.
- Render at 50 × 32 on desktop, 44 × 28 at 640–767px and 34 × 22 below 640px.
- This is an autonomous animation. No pointer tracking or blink behavior is introduced.

## Boundaries and resource budget
- Inline SVG and scoped CSS own the effect; no external assets, requests, timers, listeners or JavaScript animation loop.
- The existing title spotlight owns text hover. Its cloned eyes remain invisible and do not animate.
- Reduced motion displays the initial eye geometry without animation. The SVG is decorative, nonfocusable and excluded from the accessible heading name.
- Other sections, including the separately requested product walkthrough correction, are outside this title enhancement.

## Verification
- Inspect the live reference SVG and animation properties; compare geometry and timing.
- Check desktop and narrow viewports for title wrapping, misplaced punctuation, clipping and horizontal overflow.
- Check the spotlight clone does not produce a second visible pair; retain readable heading semantics.
- Confirm pupil transforms change while the eye frame stays positioned.
- Run existing check, zero-warning lint, build and tests; report coverage only for measured modules.

## Acceptance
- [x] Reference geometry and animation implemented.
- [x] Responsive layout and hover layering verified in browser; reduced motion reviewed against the static SVG transforms and CSS media rules.
- [x] Runtime and standalone builds include the effect.
- [x] Checks and independent review complete.

## Results
- Worktree: `homepage-title-eyes`, branch `codex/homepage-title-eyes`. Local preview: http://127.0.0.1:4189/. No merge or push.
- The original preview directory is being updated by a separate walkthrough task. This feature's changes were moved into this isolated worktree; none of that task's source changes or generated files are included.
- Read the live reference title DOM and computed animations, and its public stylesheet, to confirm SVG geometry, keyframes and timing.
- Browser widths 1440, 1024, 768, 390 and 320 have zero document overflow. The eyes remain attached to the comma; the word and comma wrap together.
- Mouse hover on the comma retains one visible eye pair. The hidden highlight copy has no animation. Observed pupil transforms change between the reference keyframe positions.
- The standalone page renders the same heading and running animation with no external eye assets. No browser errors were observed.
- `check`, zero-warning `lint`, `build` and 46 tests pass. Existing measured modules have 99.36% line, 98.80% branch and 100% function coverage. The CSS effect is verified visually and is not included in those JavaScript coverage figures.
- Independent read-only review found no remaining issue in SVG rendering, clone isolation, reduced-motion fallback or build integration. No tests were skipped or relaxed.
- The star ornament and its unused styles are removed from the source and standalone pages. The title retains one visible animated eye pair.
- Screenshots: `previews/title-eyes-no-star.png` and `previews/capability-spacing-desktop.png`.


# Workspace reference implementation

Status: finalized before implementation. Scope: medium; replace only the homepage workspace presentation and its controller. Continue on the existing isolated preview branch without merge or push.

## User decision and reference evidence
The user rejected the gesture-gated reel and requests the pictured SkillHub publishing module’s UI and interaction. Preserve the three OneAster scenes and English copy. Latest explicit user answer supersedes the earlier fixed-scrollbar constraint: follow the reference, use normal page scrolling, keep the left column pinned, stack the right cards, and do not clip the outer module.

Observed reference presentation: a fixed left column containing a 40px/52px heading, subtitle, compact dot navigation and black action; right column about 60% of the content width, 64px desktop gap, vertically arranged gray rounded cards. At the measured 1275px viewport, each right card is 669px wide and 340px tall; preview imagery sits at the lower right, while title/subtitle and explanation occupy its left. Adjacent cards remain visible. The reference DOM uses a sticky stage at 200px. Reference action inspection was unreliable in the browser connection; do not claim verified timing or reuse its hidden implementation.

## Final interaction contract
- Use normal document scrolling. The two-column module has auto height and visible overflow; the left column is sticky at the shared 200px desktop pin position. The right cards have normal flow slots and progressively offset sticky tops at 200/240/280px, leaving 40px strips as later cards cover earlier ones. No local overflow scroller, global wheel capture, gesture cooldown, predictive delta, body lock or transition gate.
- The left story block is 440px tall. Right card faces are 360px each in fixed 360px grid tracks with 24px normal gaps; the final stack height is 360 + 40 + 40 = 440px. Transparent sticky shells are 440/400/360px tall, so all three share the same bottom boundary and exit together while retaining their 40px strips. No negative margins are used. All later cards remain fully visible below the module during entry, and the next section stays after the real card list. Native page momentum, reverse direction and keyboard scrolling remain untouched. Dots scroll the page to each stable slot minus that card’s sticky inset.
- Latest user correction: remove the Developers/Teams selector entirely because Teams is not a current product feature. Use one product story with the same three sample console scenes. Do not keep inactive team copy or switch logic.
- Subsequent width correction: use the existing workspace width as the shared homepage body width. Featured models, workspace, use cases and FAQ share the same 1344px maximum container with the existing 32px desktop/20px mobile padding.
- Under 1024px or on short/touch screens, show all cards in normal page flow; no nested scrolling or hidden content. Respect reduced motion for click-to-scroll.
- Preserve all existing sample labels, data, shared shell and other homepage/secondary-page content. No new service integration.

## Modules and lifecycle
Root owns index.html and homepage-content.css. Controller reviewer owns the replacement initProductShowcase in product-showcase.js, interaction/data regression tests. Keep getShowcaseMarkup and homepage initialization API intact. Navigation binds through data-showcase-select. Product copy remains in the page markup, with no audience switch. The module is data-showcase-scroll (a layout/measurement hook, not a scroll container), each actual card data-showcase-card with the existing scene ID. Left selected navigation uses aria-current=step and aria-pressed. All three preview contents remain available to assistive technology.

The desktop viewport must fit the full 440px story below the pin position. Short/touch screens use normal single-column flow. Stable non-sticky absolute markers record each card’s normal document slot; dot targets deduct the card’s computed sticky top. This keeps reverse navigation correct after stacking. The action remains the existing console button. All product copy stays in HTML.

Controller may use one passive window scroll listener, resize/media listeners and at most one scheduled layout/selection frame. No timer or animation loop. Destroy/reinit remove listeners and restore mutated attributes/text/styles. Native keyboard scrolling must remain intact. No new code comments.

## Verification before implementation
- Replace the obsolete gesture-specific tests because the user changed that contract; retain sample math/renderer tests and add page scroll selection, last-card reachability, click-to-scroll target, responsive/reduced-motion and cleanup/reinit checks.
- Check, lint/HTML validation, build and all tests; coverage floors unchanged. Review diff independently. Check generated standalone scripts.
- In the browser, test ordinary page scrolling over both columns, continuous down/up scrolling without deliberate pauses, and natural entry/exit; dot selection; third card; dialog interaction; desktop 1440/1024 and mobile 390/320. Save a current screenshot and keep preview running on 4188.

## Acceptance
- [x] Reference-style hierarchy, proportions and adjacent gray cards.
- [x] Normal page scrolling, reverse input and natural entry/exit verified.
- [x] All three scenes and one coherent story reachable.
- [x] Responsive and reduced-motion behavior verified at the stated level.
- [x] Independent review and checks pass; no fake test green.
- [x] Screenshot and commit on preview branch; main remains unmerged.

## Verification results
- Native browser page scrolling at 1440×1000: first/second/third stable targets are 0/344/688px relative to the first scene's pin target. The left stays at 200px while faces stack at 200/240/280px. The last face ends at 640px, matching the 440px left column. The layout container remains 1128px tall with visible overflow and local scrollTop=0.
- At 71px beyond the final target, face tops are 129/169/209px and the stack ends at 569px, exactly matching the left column's top and bottom. This confirms shared release without the strips collapsing. Native reverse scrolling reaches the middle scene; keyboard activation and dots reach the first and final scenes.
- At 1024×720, the final 440px stack still matches the left column and the document has no horizontal overflow. At 768×1024, 390×844 and 320×760, cards use normal flow with complete preview content and no document overflow; tablet copy has 24px clearance within its column. Mobile navigation dots are hidden because all scenes appear sequentially.
- At 1440×640, the left and all cards return to normal flow with 360px faces and visible overflow. The console preview action still opens and closes its dialog. The generated offline homepage renders three frames without console errors; all three offline pages' inline scripts parse successfully.
- Shared width verified for all three requested modules: at 1440px their inner left/right edges are 72.5/1352.5px; at 1024px, 32/977px; at 390px, 20/355px. All three match exactly, and document width equals client width at the smaller sizes.
- Reduced-motion behavior is covered by deterministic controller tests and the explicit instant-scroll branch; no browser motion-emulation claim is made. Eleven event/geometry tests cover page scroll, stable targets, final stack/release, reverse navigation, responsive fallback, resize, cleanup and reinitialization. Their geometry model does not substitute for the browser measurements above.
- All 48 tests pass with no skips and unchanged coverage floors. Coverage is measured only for catalog-data.js, examples.js, preview-data.js and showcase-data.js: 99.37% lines, 98.86% branches, 100% functions. Independent controller/markup/CSS review found no remaining confirmed defect.
- JavaScript/CSS check, zero-warning ESLint/HTML validation and production build pass. Changes are committed only to codex/homepage-color-preview; the main checkout is unchanged and unmerged.
- Current screenshots are previews/workspace-stack-end.jpg, workspace-stack-middle.jpg, workspace-stack-1024.jpg and workspace-stack-mobile.jpg. Preview stays on port 4188.


# OneAster site completion and shared visual system

Status: implemented and verified. Scope: medium; the three existing public pages and their local demo dialogs. Design was finalized before implementation; the workspace contract below records the user’s subsequent correction.

## Contract and user decisions
- User authorizes implementation of the discussed homepage and completion of all existing pages with one consistent visual style.
- Continue in the managed worktree on `codex/homepage-color-preview`. Review before merge; no push or merge.
- Preserve the approved hero, 76px maximum title with comma, #faf9f5 hover text, responsive +16px top spacing, 64px API bar top margin, 104px capability gap, and provider-strip +60px spacing with no divider below it.
- Homepage after provider logos: featured models, product walkthrough with short quickstart, task-based use cases, five FAQs, final action. Docs and searchable model catalog remain independent pages.
- Public UI stays English, following this repository's single-locale convention. Reusable data/copy live in feature modules; no nonfunctional language switch is added.
- Models, prices, console activity, keys and responses are explicitly preview fixtures. No backend API, real credentials, payment, live status, authentication or privacy guarantees are introduced. Those remain owned by the service/backend project.

## Shared presentation
- Inter, white background, graphite text, restrained gray surfaces/borders, black primary controls; color belongs to provider marks and useful charts/status illustrations.
- Use common header/footer geometry, 44px controls, 12–16px corner radii, readable type and consistent 8px spacing. Avoid decorative gradients, repeated giant card grids, floating ornaments below the hero and exaggerated scroll motion.
- Secondary pages inherit the header, controls, focus states and dialog styling from `site-ui.css`; specific page layouts use their own stylesheets.
- Preserve functional navigation, code/model copying, mobile menu, model details/calculator, carousel controls and existing local console/status demonstrations.

## Modules / ownership
- Root: `site-ui.css`, `homepage-content.css`, `homepage.js`, `showcase-data.js`, `index.html`, shared shell integration, `app.js`, build/check/lint integration and browser verification.
- Catalog agent: `catalog-data.js`, `models.js`, `catalog.css`, `models.html`, meaningful pure catalog tests. Shared data also feeds homepage featured rows.
- Docs agent: `examples.js`, `docs.js`, `docs-page.css`, `docs.html`, relevant documentation tests. Keep existing `getExample`/`getDocsMarkup` APIs and selected model escaping.
- Common top-level module identifiers must be unique because standalone output concatenates modules. Imports stay on one line; all added assets/modules are included in the offline build.

## Interaction and resource budget
- Model catalog: combined query/capability/provider filters, sort and clear state; accessible result count and saved models. URL state must validate inputs and preserve navigation. User-storage failures must not break rendering.
- The workspace presentation and controller follow `docs/workspace-reference.md`: normal page scrolling with a sticky compact left column and three progressively stacked gray product cards. Outer overflow remains visible by the user’s explicit latest choice. Ordinary keyboard/momentum behavior is preserved; no global wheel lock or transition timer is used.
- Docs: meaningful anchored sections, curl/Python/JavaScript examples, copying, selected model retained, keyboard tabs, deep links and responsive sidebar. Explanations stay within the sample request contract.

## Implementation sequence
1. Establish the shared style and feature/data contracts.
2. Complete catalog/docs in parallel; build homepage sections and walkthrough.
3. Integrate every page and generated offline output; inspect browser layouts and journeys.
4. Independent adversarial review, resolve findings, run final gates and commit only named paths.

## Verification defined before implementation
- `check` is the JavaScript syntax/CSS equivalent of typecheck for this plain JS project; zero-warning ESLint + HTML validation; production build; all tests with existing coverage floors unchanged.
- Add behavior tests for catalog filter combinations, invalid URL values, sort stability, safe model lookup and sample walkthrough aggregation. Preserve selected-model/escaping tests and existing fixture tests.
- Browser widths 1440, 1024, 768, 390 and 320: no document overflow, legible model rows and code, consistent shell, no clipped dialogs or overlapping sections.
- Journeys: homepage model to detail to docs with selected model, catalog query/provider/capability/sort/save/empty reset, docs language keyboard switching and copy, desktop walkthrough scroll/manual step/reverse scroll, mobile walkthrough, FAQ, navigation/menu, console sample-key form, status and offline output.
- Inspect tests for skipped/deleted assertions and report coverage only for measured modules. No real-service E2E claim; all interactions remain local.

## Acceptance
- [x] Homepage content complete and coherent.
- [x] Catalog and docs complete with consistent shell and controls.
- [x] Existing local demos preserved and visually unified.
- [x] Responsive layouts and meaningful journeys verified.
- [x] Check/lint/build/test + independent review complete.
- [x] Screenshots saved; changes committed on preview branch; main unmerged.


## Verification results
- Check, zero-warning lint/HTML validation, production build and all 48 tests pass. No skipped tests or weakened coverage floors. Existing example/preview tests retain their assertions.
- Measured coverage applies only to `catalog-data.js`, `examples.js`, `preview-data.js`, and `showcase-data.js`: 99.37% lines, 98.86% branches, 100% functions. The event controller has eleven additional deterministic event/geometry tests; these do not claim real-browser layout or E2E coverage.
- Real-browser checks: public pages at 1440, 1024, 768, 390 and 320 widths have no document overflow; shared header/logo/control dimensions match. Catalog combined filters, numeric sort, save/reload/unsave, empty/reset and detail calculator work. Selected model reaches docs; language tabs, keyboard navigation, copying and anchors work. Mobile navigation, FAQ expansion and sample-key creation work.
- Workspace verification and reference geometry are recorded in `docs/workspace-reference.md`; prior reel-specific claims are superseded by that acceptance contract.
- Review fixes for shared pages: mobile descriptions use noninteractive headings; shared mobile shell overrides removed. Workspace-specific review and regression coverage are recorded with its current contract.
- All three offline files have syntactically valid inline scripts and embedded font/provider/favicon assets. Offline homepage opens in browser, renders six featured rows and three console frames without console errors.
- Preview screenshots are saved in `previews/site-*.jpg`. Preview remains on port 4188. Main is unmerged; backend/authentication/payments/live prices and monitoring remain outside this public frontend task.
