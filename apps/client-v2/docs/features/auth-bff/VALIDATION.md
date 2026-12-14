# 认证验证

当前完整记录位于 ../console-core-api/VALIDATION.md。

认证定向验证：40文件、642用例通过；statements 98.73%、branches 98.72%、functions 99.07%、lines 99.28%，既有认证门禁通过。缺陷回归包含旧路径404、UTF-8边界、畸形401保留Cookie、缺少owner时的401/503/有效恢复、会话真实到期、日历日期非法和生产回环上游配置。

浏览器覆盖登录/重载/退出、跨标签账号隔离、portal秘密清理、不可用恢复、到期返回登录及凭据不泄漏；完整四门、生产浏览器和真实本地接口旅程数字以控制台验收记录为准，不以替身称作真实接口验证。

## 登录代理与发行方身份

2026-10-23，按后端正式登录代理文档验证：公共 nginx 覆盖客户端地址，旧 BFF 将登录发往8081而不是专用 Core Origin。回归先确认1个端点/可信凭据用例失败；隔离 HTTP Core/nginx 替身预置共享出口桶已占满时，旧请求实现导致另一客户端登录被429拒绝，新直连协议可分别保留IPv4/IPv6客户端身份。未向常驻后端发送失败登录，也未修改其限流数据或部署。

发行方回归先确认缺少/非法本人 issuer 的2项用例失败；相同用户ID、不同已验证issuer的客户端边界用例也在原实现失败。修复后 `/me` 必须包含合法UUID，已封装issuer不匹配按会话变化处理，登录额外issuer始终不可信；Cookie可往返保留已验证issuer，未知issuer补全保留当前UI代次。

本批定向检查：40个测试文件、642个用例通过；认证 statements 98.73%、branches 98.72%、functions 99.07%、lines 99.28%，既有认证覆盖率门禁通过。定向类型感知oxlint与格式检查通过，架构检查通过。完整仓库四门与TLS浏览器回归由根集成验收统一执行，本批不以隔离替身代替真实部署验证。


## 快速登录身份绑定回归

登录在 status 与 login 之后完成本人查询，验证用户 ID 和 issuer 后才写入密封 Cookie、返回成功。本人查询失败不修改原 Cookie；密封完成后计算实际 Cookie 选项，不足一秒、Max-Age 为零的会话返回失效错误，不以成功响应删除旧凭据。

此修正消除首次登录缺少 issuer 时的恢复/刷新尾流；未知发行方补全本身不增加 identity revision。生产浏览器先红证据为：立即填写密钥弹窗时额外恢复触发第二个 RSC，释放响应后随机页面 key 重建导致输入脱离。相同网络门控和快速操作在修复后通过，不增加等待。原 Studio context-window 旅程也已通过；跨账号旅程通过创建和伪 issuer 校验后，停在既有公开页 Account link 与 sign-out helper 按钮契约不符处，未把该阻塞当作认证通过。

新增 16 项回归覆盖核实期间不发布身份、验证后安全投影与 Cookie issuer、401/403/429/503、畸形信封、缺失或非法 issuer、不同 ID、网络异常以及 0/1/500/999ms 拒绝与1000ms成功。初始10项和过期边界取得修前失败证据，修后通过；独立500ms公开service复现也从成功写Max-Age0改为失效且零写入。

本次隔离快照全量单测193文件2340用例通过，配置内覆盖率门禁通过。全仓 statements 91.33%、branches 89.58%、functions 88.76%、lines 93.42%；认证模块合计 statements 98.74%、branches 98.73%、functions 99.07%、lines 99.29%。typecheck、build与本次文件类型感知lint/格式通过。全仓lint仍有带入快照站点store和Studio测试的8项既有报错；test在单测后停于未配置CMS的开发docs入口readiness超时，生产smoke未执行，进程和端口已清理。未改动这些任务外文件，不声明本轮四门全绿。

## 2026-10-26 登录注册字段与 Toast

按后端仓库当前 `auth.go` 与 `public_accounts.go` 对齐用户名处理：登录按 Core 小写结果计算 64 UTF-8 字节上限，提交保留原始用户名；注册按逐码点小写结果检查用户名，不去除首尾空白。密码原样提交，登录最多 128 UTF-8 字节，注册为 15–128 UTF-8 字节。表单字段错误与接口错误沿用 Toast，保留字段标记和焦点定位，不显示行内错误。邮箱链接注册仍未接入，未更改其开放状态或发布 Payload 文案。

修复前定向回归 82 项中 10 项失败，复现多字节用户名溢出放行、注册空白被接受和登录用户名被改写；修复后全量单测 236 文件、3322 用例通过。全仓 statements 92.96%、branches 89.73%、functions 91.94%、lines 95.12%；认证模块合计 statements 98.71%、branches 97.65%、functions 99.12%、lines 99.32%，认证配置内门禁通过。全仓覆盖率门禁未通过：`models/service/core/quote-response.server.ts` 分支 83.33%，`studio/domain/studio-format.ts` 分支 75%，均低于各自 85% 门槛，未修改这些范围外实现或门禁。

`bun run test` 因上述覆盖率门禁停止，随后单独执行 `bun run test:smoke`，开发和生产各 7 项通过。`bun run test:e2e e2e/auth.spec.ts e2e/auth-validation.spec.ts` 的开发模式 16 项通过，覆盖空表单、用户名字节上限、注册空白、密码字节边界、纠正后注册、接口错误、中英文和 RTL。生产模式首次 15 项通过，新增用例因关闭 Toast 的角色定位不适配其 `aria-hidden` 状态而失败；定位修正为标签后，生产重跑被验证期间新增的范围外类型错误阻止，未声明最终生产认证回归全通过。

本次文件的类型感知 oxlint、oxfmt 和架构检查通过。全仓 lint 的格式检查在已有 `console/__test__/console-loading.test.tsx` 失败。typecheck 和 build 首次通过；之后工作区其他在途改动新增 `AuthError.code`，造成媒体模块错误类型不兼容，最新 typecheck 还报告支付动作引用的 `PaymentIntent`、`PaymentOrderQuery` 未导出。生产重跑因这些范围外改动无法完成，未代修或回滚。验证统一使用缓存的 Bun 1.4.3，浏览器使用本地隔离上游，未创建线上账号、提交或推送。


## 2026-10-30 六位密码与多语言错误反馈

注册密码对齐当前 Core `validNewPassword`：至少 6 个 Unicode 码点、最多 128 个 UTF-8 字节，且不能全部为 Unicode 数字；登录保留已有账户的密码规则。初始页面不展示规则，字段校验失败时显示本地化行内错误、红色边框和图标，并定位首个错误字段；服务端字段错误只随对应字段修改清除，表单级错误持续可见，失败保留输入。密码提示改为普通语言，过长时单独提示缩短，不在 UI 中解释字节编码。

4 个新增入口回归在修复前全部失败，复现六位密码拒绝、行内错误缺失、编辑无关字段清除错误与登录失败缺少持续反馈；修复后通过。独立只读审查发现安全验证字段没有错误展示路径、空字段失焦可能回落到浏览器原生语言，两项均取得先红后绿证据。12 种语言覆盖初始无提示、空字段失焦、规则错误与过长密码；保留安全验证令牌重置与失败后的输入内容。

最终全量单测 331 文件、4234 用例通过；statements 91.65%、branches 87.54%、functions 91.49%、lines 93.90%，Vitest 配置匹配范围内覆盖率门禁通过，不据此声明存在全仓统一覆盖率门槛。`bun run test` 完整通过一轮（当时单测 4233 项，开发／生产各 9 项冒烟）；最终错误展示私有函数抽取后重新执行全量单测，得到上述 4234 项结果。`bun run typecheck` 通过。

验证使用隔离 CMS/Core 替身，不创建线上账户。CMS 文案交接见 [当前消息交接](../../contracts/ui-message-handoff.md)，消息键及 ICU 参数保持兼容，无本地运行时回退；尚未发布 CMS、推送或部署。工作区期间出现模型页面、相关文档和 Next 自动改写的 `tsconfig.json` 等其他在途改动，未回滚或代修。

最终生产模式认证定向回归 27 项通过，包含六位密码注册后登录、字段错误定位、重复账号、Cookie 与凭据边界、中英文窄屏和阿拉伯语 RTL。初次复跑有 25 项通过，另 1 项在关闭 trace 时因共享 `test-results` 文件被清除而报 ENOENT；改用独立输出目录后 27 项全部通过。另一个模型详情 320px 动作布局用例曾失败，属于期间的模型页面在途改动，认证定向命令只选择受影响旅程，未修改或弱化其断言。

最终生产构建通过；完整 lint 的架构检查和类型感知 oxlint 通过，格式检查仅在期间自动改写的 `tsconfig.json` 失败，未修改该范围外文件，不能声明完整四门全绿。

最终文案另在开发模式执行 5 项受影响浏览器用例，全部通过，覆盖中文简明提示、初始隐藏、空表单、上限错误与六位注册登录。所有新增文案均使用现有消息键；Bun 实际版本为 1.4.4。


## 2026-10-30 实际 CMS 文案同步

用户反馈当前页面仍显示“密码至少 8 个字符，最多 128 个 UTF-8 字节”。真实 `http://127.0.0.1:9090/zh/register?next=%2Fconsole` 响应与 `https://cms.oneaster.ai/v1/public/interface?locale=zh&messageContractVersion=oneaster-ui.v10` 均复现旧文案，说明之前只修改本地资源与交接稿未覆盖实际读取数据。

通过 CMS 官方 CLI 查询到 `message-bundles` 的 live mode 为 direct。读取现有五语 auth v10 文档及修订后，仅合并 validation.username、validation.registerPassword、validation.loginPassword 三个字段，使用带原 revision 的 documents.update 保存现有 en、zh、ar、de、fr 五条记录，均从 revision 1 更新到 2；未调用 publish、创建新语言、修改其他命名空间或部署代码。

五种语言的公开 interface 逐项返回新文案，且 auth 中其余消息与更新前完全一致；当前 9090 页面的新 HTML 响应包含“密码至少 6 位，不能全是数字。”及“密码太长，请缩短后重试。”，不再含旧八字符提示。原浏览器标签页保留已加载的旧 provider 消息，刷新后读取新数据。此次只更新 CMS 内容与交接记录，未改运行时代码，未重复执行四项代码门禁或生成新的覆盖率数字。


## 2026-10-30 正式提示措辞

根据用户对网站提示语气的反馈，将简体中文提示改为“密码至少包含 6 个字符，且不能仅由数字组成。”，同步繁体中文本地配套文案与现有浏览器断言，未改变密码校验规则。CMS 中文 auth v10 文档通过 documents.update 从 revision 2 保存至 3，仅 validation.registerPassword 一条消息发生变化；公开 interface 和当前 9090 页面的新响应均返回正式提示，旧口语化提示不再出现在该页面的新响应中。

文案相关单测 2 文件、34 项通过；中文浏览器定向回归 1 项通过。完整单测 331 文件、4234 项通过，开发和生产各 9 项冒烟通过；statements 91.65%、branches 87.54%、functions 91.49%、lines 93.90%，配置匹配范围内覆盖率门禁通过。typecheck、build 通过；lint 的架构、类型感知检查通过，仍仅受范围外 tsconfig.json 格式问题阻塞，未覆盖他人在途改动。未推送或部署代码。


## 2026-10-30 参考常见网站表单语气

参考 [Ant Design 表单示例](https://4x-ant-design.antgroup.com/components/form-cn/)的输入指令式提示和 [Apple 密码要求说明](https://support.apple.com/zh-cn/guide/security/secbd5822138/web)的简短规则表述，将中文错误消息调整为“请输入至少 6 位的非纯数字密码”。仅借鉴措辞方式，不采用参考网站的密码长度或组合规则；同步繁体中文配套文案、验证资源与现有浏览器断言。

CMS 首次保存返回 503；重新读取确认修订仍为 3 且尚未写入后，使用当前 revision 重试，仅更新 registerPassword，成功至 revision 4。公开 interface 与当前 9090 页面的新响应均返回新消息，auth 其余消息与重新读取的记录保持一致。

两文件 34 项文案单测与 1 项中文浏览器定向回归通过，git diff --check 通过。本轮仅调整文案与配套断言，未重跑 lint、typecheck、build、全量 test 或覆盖率，不把前轮门禁数字作为本轮新结果；未推送或部署代码。


## 2026-10-30 其他语言简短提示统一

将 12 种内置语言的 registerPassword 文案统一为简短输入指令，保留至少 6 个字符、不能为纯数字的含义；英文为“Enter at least 6 characters, not just numbers”。同步当前消息资源、v10 英文 source、验证种子、交接稿与受影响的既有断言，不增加消息键或参数，也不更改密码规则。

现有 CMS 英文、阿拉伯文、德文、法文 auth v10 文档仅该条消息从 revision 2 更新至 3。核对公开语言注册表发现，当前启用中文已使用新建的 cn 文档，保留的 zh 文档并非当前中文入口；通过受限于 message-bundles 的创建审计与 documents.get 定位当前记录，仅将其中 registerPassword 从早先六位提示更新为已确认中文提示，revision 1 至 2。未改变语言配置或其他消息。当前 en、cn、ar、de、fr 五语的公开 interface 和页面响应均返回目标提示，auth 其余消息与各自更新前保持一致。CMS documents.list 持续返回 503，使用正常授权的审计读取及按 ID 读取完成定位，没有直接数据库写入或绕过权限。

文案、表单与消息契约定向单测 4 文件 103 项通过，开发模式认证浏览器回归 5 项通过，git diff --check 通过。本轮仅调整文案与配套断言，未重跑 lint、typecheck、build、全量 test 或覆盖率；未推送或部署代码。
