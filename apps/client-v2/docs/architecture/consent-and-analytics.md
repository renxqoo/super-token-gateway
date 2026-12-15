# OneAster 访客授权与页面统计

## 发布条件

new-cms 的公开界面需要提供当前语言完整的 `messages.consent`，并在 `legalLinks` 发布 `cookie` 和 `privacy` 两份协议。任一条件缺失时，不显示授权控件，也不启用统计。界面文案和契约见 [多语言交付资源](../contracts/ui-message-seeds.json) 和 [消息契约](../contracts/ui-message-contract.json)。这些文件只用于交付与验证，应用在运行时读取 CMS。

服务端在生产模式读取 `ONEASTER_GTM_ID`。正式站 `ONEASTER_APP_ORIGIN=https://oneaster.ai` 未设置该项时使用 `GTM-PKK8ZT9N`。其他域名默认关闭。显式空值或格式无效会关闭 GTM。开发模式和携带 CMS 预览 Cookie 的文档不加载容器。配置变更后重启服务并重新打开页面。

## 用户选择

语言根布局内的 ConsentProvider 管理当前浏览器的选择。公开页面在视口底部固定显示通栏，桌面端文案和操作并排，窄屏分行。页面可继续滚动，底部按通栏实际高度预留空间。页脚的 Cookie 设置可重新打开同一底栏，关闭后焦点回到设置按钮。首次访问、拒绝、记录损坏、版本不符、超时和存储不可用均不启用可选统计。必要的身份验证、语言和支付状态不受影响。

本地存储键 `oneaster_privacy_consent` 的版本为 1。记录含独立的 `analytics`、`marketing` 布尔值和 ISO 时间 `updatedAt`，有效期为 180 天。全部接受或全部拒绝同时设置两个选项。标签页通过 storage 事件同步，页面恢复时重新读取。请求头 Sec-GPC 或浏览器 Global Privacy Control 信号优先，已有同意会改为拒绝。

## 埋点边界

业务组件通过 `src/modules/analytics` 的 `useAnalytics()` 使用类型化的 track 接口。事件定义和允许上报的字段在 events.ts 中集中维护。按语言和公开路径变化自动发送一次 `oneaster_page_view`，只传页面类别 `page`。不发送原始路径、搜索参数、表单内容、用户或订单标识。授权前没有事件队列，接受后仅记录当前页面。新增自研适配器时实现 AnalyticsAdapter 并在 AnalyticsProvider 中注册，分别执行对应的用途检查。发送错误由各适配器隔离。

Google 容器同时要求分析和营销授权。页面在加载容器前按顺序写入 Consent Mode v2 的默认拒绝、明确授权及初始化命令。撤回时更新拒绝信号，清除当前站点可访问的常见 Google 统计和广告 Cookie，重新加载文档以终止第三方脚本。已加载容器的公开页面切换到登录、控制台、创作等非公开路径时也重新加载文档，保留授权和 Cookie。

## 容器验收

使用 Tag Assistant 核对容器内所有标签的授权检查和触发器。若接入 GA4，可将 `oneaster_page_view` 映射为一次页面浏览，关闭重复的自动页面浏览及历史记录触发器。第三方标签能自行读取浏览器信息，需在容器中禁止采集原始 URL 参数、来源页敏感信息和表单数据，并限制到公开页面。检查容器内实际启用的供应商和发布的政策一致。

使用 `bun run test:e2e e2e/consent.spec.ts` 运行浏览器验证。测试服务使用独立容器 ID，Playwright 拦截 Google 请求。真实容器验收需在发布环境进行。
