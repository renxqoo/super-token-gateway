# 控制台 Core 施工图

状态：实现完成，最终门禁与并行 CMS 集成按 VALIDATION.md 记录。

1. 保存并移入当前基线，隔离worktree安装锁定依赖；读取安装版Next.js关于fetch、cookies、Server Functions与授权文档。
2. 首个垂直切片：Core status/login/me/logout + 本站cookie + 注册能力映射；更新认证协议测试与状态化TLS替身，验证登录、重载、到期、退出、隔离、错误与密封。
3. 通用C端请求边界、钱包金额投影与页面错误/重试；Key列表、创建、撤销异步适配；余额/冻结余额/流水和 NOWPayments 充值；用量聚合、筛选分页与导出。
4. 迁移受保护route装配与相关现有测试、架构允许的公共入口；同步旧auth文档中当前行为，历史记录放专用迁移文件。
5. 运行四门、受影响E2E、真实本地联调与独立对抗审查。只将相对基线的本次差量合并回原工作区，逐文件检查并发修改冲突，不覆盖他人在途文件，不提交混合产物，不push。

受影响面：auth公共服务端端口、AuthUser ID类型、Core HTTP/DTO、密封cookie结构、上游配置、console资源命令与route、i18n、测试替身/架构检查和文档。无数据库迁移；支付订单通过 Core 创建托管 invoice，状态查询由付款页面内的有界轮询负责。充值实现见 [NOWPayments 用户端充值](../nowpayments/DESIGN.md)。

补充实施：概览钱包卡片与钱包页共享 WalletBalanceCards；资源组件在新的服务器响应下重建，清除上次页面实例的弹窗与异步任务。请求导出通过专用 BFF 返回文件，错误在原页面显示并保留限流重试信息。认证登录使用独立受信 Core 入口，避免公共 edge 的 TCP 对端地址覆盖用户 IP。

最终会话收口：ConsoleAuthBoundary 持有恢复端口并通过 account 公共入口下发；缓存 layout 下的新 page 鉴权失败不再返回空内容，所有认证终态错误统一恢复。Provider 与导航 scope、动作和导出绑定 issuer + id。动作 owner 非法输入按会话变化拒绝，不抛出空对象访问错误。
