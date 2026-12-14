# 页脚宣传渠道

官网、模型和定价等使用 SiteFooter 的公开页面展示 CMS 已发布的宣传渠道。内容来自站点单例的 `footer.socialLinks`，通过既有 interface 聚合读取；不额外查询独立平台接口。

每行包含稳定 UUID、当前语言名称、HTTPS 地址和可选媒体图标。数组最多 20 项，按内容顺序展示；启用状态由 CMS 公开投影过滤。平台名称不使用固定枚举，新平台和同平台多个账号都可添加。名称最多 256 个 grapheme 字符簇，地址不允许凭据、空白、控制字符、相对路径或非 HTTPS 协议。

服务端复用站点解析与媒体物化，严格拒绝缺失/null 列表、重复 UUID、超限、非法名称、地址和图片。PublicLayout 经 SiteFrame 的 socialLinks 槽位装配 PublishedSocialLinks；没有站点或空列表时不生成空列表容器。站点数据不可读时使用既有 readAvailableContent，保留页面主要内容、模型目录和协议入口。

链接显示文字名称，图片使用空 alt 作为装饰；固定新标签页打开并使用 noopener noreferrer。宣传渠道沿用 CMS 站点配置，显示在品牌说明下方。桌面端该区域位于模型目录左侧，公司与协议入口位于右侧。窄屏可自然换行，支持键盘和 RTL。公开页面的返回顶部按钮距底部至少 6rem。

CMS schema 和公开投影须先于此 client 上线；当前列表是必需契约。CMS 的 site v2→v3 迁移为现有 Footer 补齐空列表，不自动创建官方账号或发布草稿。数据规则和迁移验收见同级 CMS 仓库 `docs/design/oneaster-content/SOCIAL-LINKS.md`。

验证入口包括站点解析与组件用例，以及 `bun run test:e2e e2e/social-links.spec.ts` 的公开、空列表和畸形内容旅程；既有模型目录和协议入口随同验证。
