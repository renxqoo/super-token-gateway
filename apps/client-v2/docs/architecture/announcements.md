# 站点公告

公开站点布局、登录注册布局和本地化 404 页面通过共享的 Suspense 边界读取 CMS 公告。公告在普通文档流中位于页面导航上方，随页面滚动。控制台页面不挂载公告组件。SiteFrame 的相对定位容器承载首页透明导航和首屏。

`modules/announcements/server` 只读取 `GET /v1/public/announcements?locale=...` 的 `oneaster-public.v1` envelope。数据为 `{ announcements, nextChangeAt }`，公告包含 `id`、`versionId`、`updatedAt`、`message`、`icon`、`theme`、`link`、`endsAt`。`src/lib/content/contracts.generated.ts` 同步自 CMS `packages/api-client/src/public-content.generated.ts`，沿用客户端无扩展名 import。公告模块在公共 DTO 基础上细化安全 PublicLink。解析复用 site 安全链接和内容校验；时间为 UTC，外链仅 HTTPS。内容、排序及启用时间由 CMS 决定，空结果和故障不生成本地广告。

浏览器仅向 `GET /api/announcements?locale=...` 刷新。该边界只接受单个合法 locale，不接受路径或其他上游参数；响应与错误均为 no-store，请求信号传递至 CMS 有预算的匿名读取。缺少 CMS 公告控制文案时隐藏整个公告功能并输出诊断日志，不回退到本地语言。初始快照附带服务器渲染时间，避免公告在 SSR 与 hydration 之间到期导致首帧不一致，挂载后立即核对时界。

每页实例拥有独立请求、时界定时器和轮播定时器。关闭后全部停止；pathname、query 或语言变化创建新实例，hash 变化保持关闭状态，无持久化记录。即使列表为空，nextChangeAt 仍安排刷新；响应跨过该边界时立即补读一次，重复旧响应或失败不无限重试。endsAt 到期先剔除公告，再刷新；请求等待或失败不会延长过期内容。恢复可见时核对时间并重新读取。卸载、关闭和页面变化均取消请求并移除监听。

多条公告每六秒自动切换，提供前后切换和关闭按钮。悬停、焦点位于公告内或页面不可见时停止自动切换；减少动态效果偏好下不自动轮播，仍支持手动前后切换。单条无轮播控件。不使用 live region，不自动移动焦点。桌面短文案高度为 36px，按钮使用紧凑尺寸。关闭按钮靠视口右侧，窄屏文案自然换行、公告随内容增高。带链接的公告将文案与无边框斜箭头放在同一个可点击区域，文案和 CMS 发布的链接标签共同组成无障碍名称。站内链接通过 PublishedLink 保留语言和匿名控制台登录目标；HTTPS 协议判断不区分大小写，外链新页使用 noopener noreferrer。

界面消息固定为 `site.announcements.{label,close,previous,next}`，均无参数。冻结规则位于 `src/i18n/message-contract/site.json`，十二种本地契约资源及五种测试发布 seed 提供同名键；运行时只消费 CMS 发布消息。

组件测试覆盖轮播、暂停、取消、路由恢复和时间边界；服务端测试覆盖 DTO、安全链接、固定请求与 API 边界。`bun run test:e2e e2e/announcements.spec.ts` 验证展示路由、控制台隐藏、匿名及登录链接、宽屏和窄屏 RTL 的关闭按钮位置、未来开始及过期失败。该旅程使用全局发布故障装置，因此归入串行 publication-faults 项目。
