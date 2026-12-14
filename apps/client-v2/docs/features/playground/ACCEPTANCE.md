# OneAster Playground 验收入口

目标、授权与稳定 ID 见 [SPEC.md](./SPEC.md)；前端拟定的请求/响应/错误与后端待对齐项见 [API-CONTRACT.md](./API-CONTRACT.md)；任务、测试和真实结果见 [TASK-PLAN.md](./TASK-PLAN.md)。

本次只改 client/CMS，Gateway 全部只读；文本本机 IDB，媒体历史权威来自后端。前端按拟定 generations/capabilities/尾帧契约先完整实现，接口未部署显示真实 unavailable；用户另行安排后端对齐与联调。不以 legacy task 扫描或本机媒体历史代替。用户已授权功能完成且验证通过后合入 client/CMS main 并 push；不部署。

| 行为范围 | 稳定验收 ID | 本次边界 |
| --- | --- | --- |
| 详情入口、能力恢复、参考工作区 | PG-G01、PG-G06、PG-G07 | 详情内实现，失败保留草稿，无 mock |
| 默认值/false/0/预设/时长联动 | PG-G08、PG-T02、PG-V02 | 真实 CMS 发布与执行契约交集 |
| 桌面/窄屏/RTL、键盘和错误 | PG-G02、PG-G03 | 真浏览器布局/滚动/焦点 |
| 文本设置、Markdown、会话操作 | PG-T01–05 | 本次实现 |
| 20完整轮+pending、19旧轮+当前发送 | PG-T06、PG-T07 | 真 IDB，Core ID 分区，本地估算，无新预算 API |
| 401/中断/刷新、身份隔离 | PG-T08、PG-T09、PG-S03、PG-S04 | 原 intent 只读恢复，无自动重付 |
| 图片多参考/整批/复用/上传 | PG-I01–04、PG-U01–03 | 真协议、PNG/receipt/清理 |
| 视频首尾帧/参数/等待/播放 | PG-V01–04 | 前端含尾帧与交换完整交互；后端 capability/映射待用户安排联调 |
| 钱包音频/TTS/音乐/ASR/翻译 | PG-A01–04 | 按真实模式实现，完整后端历史消费者本次交付，真实归档/跨设备待联调 |
| 历史列表/详情/复用/完整产物 | PG-H01–06 | 前端+BFF+契约测试完整实现；后端索引/过滤/持久内容与期限外部依赖 |
| 未就绪与隐私/只读 | PG-H02、PG-H04、PG-S01、PG-S02 | 404路由/501/503/错schema不变空历史；受限URL/白名单，不泄漏upstream/private，不触发生成 |
| 认证/模型绑定/参数拒绝/余额 | PG-G05、PG-G09、PG-G10、PG-S01–04 | 现有钱包/认证边界，CMS 不存执行资源 |
| 全语言/真实发布 | PG-G04、PG-G08、PG-T02 | oneaster-ui.v11可选playground namespace，出现即完整严格验证；移除本地copy，旧包不冒充完整Playground |

最终记录分别列明前端与 CMS 实现/隔离契约测试、真实后端联调结果、外部尚未对齐项及未执行/失败检查。fixture 不能证明后端 owner/source 过滤、同步归档、尾帧 adapter 或跨设备完整性；前端四门禁通过不等于线上全链路完成。

T1/T4/T3H 取消草稿不属于交付，其局部证据不计当前通过。纯文档不运行四门禁或 coverage；产品按 TASK-PLAN 记录真实用例数、statements/branches/functions/lines 和配置内门禁，不编造未运行数字。

最终同版本实际命令、用例、覆盖率、独立审查与外部依赖记录见 [VERIFICATION.md](./VERIFICATION.md)。
