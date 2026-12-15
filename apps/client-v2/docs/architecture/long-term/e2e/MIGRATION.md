# E2E 路由与架构迁移

状态：完成；最终验收见 [VALIDATION](../VALIDATION.md)。基线：2026-10-22 routing-baseline-7ouvcm1m。

## 不变的行为基线

现有163项（含新增架构SEO7项）保留业务、视觉、交互、认证隔离与安全断言。默认路径迁为/en，指定语言案例使用对应显式URL；URL语言优先Cookie。认证returnTo仍为受限逻辑路径，测试helper将结果与规范化语言URL比较。

旧model detail fixture服务端入口不再被Playwright导入，独立预期直接读取演示JSON并验证结构；消息预期使用i18n/testing/messages只读基线。

## 已确认的装置调整与退役

| 测试名                                                                                    | 调整                                                                                                                                                         | 当前source证据                                                                                                                 |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| mobile console entry opens the dashboard without requiring guest login                    | 改为authenticated mobile entry，先真实登录；保留原路由/几何/dashboard断言                                                                                    | console各page调用readNextAuthSnapshot，匿名不渲染；header/auth-bff另验guest转login                                             |
| authentication fields and consent keep their functionality without black focus frames     | 改为认证与注册字段焦点；Email address/Your name→Username，Log in to preview→Log in；退役consent checkbox的check/Space断言，补注册Password/Create account焦点 | auth/auth-form.tsx只装配username/password及按真实siteStatus出现的验证字段；没有consent；auth.spec已有注册无checkbox契约        |
| console selects, key forms and payment history searches retain plain borders when focused | 增加真实登录装置，保留全部视觉/焦点断言                                                                                                                      | console数据查询与页面访问均要求authenticated                                                                                   |
| payment input focus preserves validation borders and payment method selection             | 增加真实登录，保留金额、验证与radio断言                                                                                                                      | 同上                                                                                                                           |
| HTTP IP access without randomUUID keeps the carousel, keys and demo top ups working       | 增加真实登录，保留缺randomUUID模拟、carousel、创建secret与金额断言                                                                                           | 缺浏览器API不意味着绕过console认证                                                                                             |
| login survives reload...secure sealed cookie、logout503 retains original cookie...        | Cookie名称按真实运行模式精确比较；仍保留secure/httpOnly/sameSite/path、密封与清除断言                                                                        | auth/service/read-auth-config.server.ts：production使用__Host-oneaster-session，development使用oneaster-session；TLS两者secure |
| transient authentication error Toast fits...                                              | 切换语言后先等待目标URL/lang再填写并提交                                                                                                                     | 语言切换为异步RSC导航，不能把即将卸载旧表单当成新表单填写                                                                      |
| all language namespaces...                                                                | development长旅程给90秒总预算，production保持30秒；不改变断言或期望                                                                                          | 单用例包含模型3tabs、12次viewport检查、9路由与真实登录，development还包含冷编译                                                |

焦点helper先等待目标控件enabled，再保留原有focus-visible、2px蓝色outline和边框不变断言；SSR认证配置读取中的disabled输入不应尝试抢焦点。

新开popup立即编辑费用输入与初始语言选择，先等待实际networkidle以越过SSR先到、客户端脚本尚未hydration的窗口；完整业务预期保持（包括$0.0105人工算例）。

新架构SEO测试覆盖真实SSR正文、canonical/hreflang、可信站点origin缺省行为、sitemap/robots、auth/console noindex、点号模型路径、unknown404、URL压Cookie、locale内链、Router Cache历史一致性、RSC失败fallback恢复、公开HTTP不请求认证上游。

## 验证与真实红例

- 定向type-aware oxlint/oxfmt通过；清除本worktree旧路由的.next/types生成产物后完整typecheck通过。
- 首轮development完整163项：130通过、33失败，7.7分钟。此轮运行快照早于上表部分装置修正；不将其报告为通过。
- 独立RSC失败fallback回归通过：阻断1次真实RSC，Next回退整页导航；等待实际网络与hydration稳定后可再次切换语言并保留query/hash。
- 已确认source红例：docs语言切换丢Python tab；model语言切换丢playground draft；billing语言切换把1234.56还原25；Router Cache后退到ar但Cookie仍en。保留失败断言交所属实现修复。
- 无JS detail返回列表query断言保持，父任务已裁决采用净化catalog查询参数的动态SSR保留行为；模型费用人工算例通过hydration同步后复验通过，未改预期。
- 首轮还含development冷编译长旅程总超时及少量视觉/水合疑似瞬态，按失败分组复验；不降低视觉阈值或跳过业务路径。

## 未完成验收

- [x] 源修复后重跑语言UI/Cookie红例
- [x] production构建产物与ONEASTER_SITE_ORIGIN=https://oneaster.test一致的相关集合
- [x] 所有失败逐条归因并核销
- [x] 父任务集成四门与独立审查

## 分组复验

- 认证/隔离/焦点/缺randomUUID共21项分组：20通过；剩余注册字段初始disabled抢焦点已修正helper等待enabled，随后独立通过。
- 注册焦点、zh-TW完整旅程、模型费用与回退journey、B-CAT-2共4项独立复验全通过；费用仍使用$0.0105预期，未改计费逻辑。
- RSC失败fallback回归独立1项通过。
- 完整typecheck与E2E定向oxlint/oxfmt持续通过。

- 12语言完整跨页面旅程、3项auth语言Toast、catalog 320px与model detail 390px分组17/17通过，2.6分钟。未降低几何或可访问性期望。
- 全部焦点案例与homepage分组13/13通过，32.9秒。
- 首轮33个失败已分组核对：28个属于已迁移装置或单worker无法复现的development并发冷编译/水合时序；对应失败用例均已在分组复验通过。剩余5个source行为为docs tab、playground draft、billing draft、历史cookie与无JS返回query；父任务已保留全部旧断言实施修复，待集成再次验收。

## 集成验收进展

五项源修复后，在隔离 worktree 的 development 分组保留原断言复验，5/5 通过（10.9 秒）。随后主仓完整 production 集合 163/163 通过（1.9 分钟），包含实际 SSR/SEO、语言、首页、认证、模型及控制台旅程。

独立审查后继续在现有语言切换旅程中补充 systemPrompt、temperature、maxOutputTokens 及两项费用输入断言，不增加用例数。补充断言在修复前因 systemPrompt 丢失真实失败；最终修复后结果见父目录 VALIDATION，不以先前 163 项结果代替新增断言验收。

主仓完整 test 的单测已通过，开发冒烟因同仓原先运行的 Next dev 持有目录锁而未能启动。保留原有开发进程，改在相同源码和 Origin 的物理隔离 worktree 完整复验；真实最终记录见父目录 VALIDATION。

最终源码完整 production 集合 163/163 通过（1.1 分钟），包含最后新增的参数/估算断言；隔离同 hash 快照完整 test 通过，双模式冒烟均 2/2。真实最终数字见父目录 VALIDATION。
