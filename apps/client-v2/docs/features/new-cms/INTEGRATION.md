# new-cms 接入实施入口

状态：定稿，用户已于2026-10-27确认实施。

权威设计位于 new-cms 仓库 `docs/design/oneaster-content/DESIGN.md`、`CONTRACTS.md`、`IMPLEMENTATION.md`。本文件记录 client 所属边界，不复制另一份接口定义。

## 1. 用户裁决

客户端全量替换旧CMS接入，无旧内容数据迁移，无兼容层。保留首页视觉与交互、模型目录/详情、动态语言和RTL、资料参数编辑及真实在线试用。业务modelId与CMS UUID、slug分别使用。

产品内容改由new-cms提供。AGENTS、当前架构文档和门禁中将Payload作为唯一内容源的规则在本次授权内同步改为new-cms；Core仍拥有认证、Key、余额、充值、用量、实际执行和计费。

## 2. 完整替换面

模型详情、模型资料预览与媒体读取使用当前公开内容协议；公开使用文档由 `docs.oneaster.ai` 独立提供。`src/lib/content` transport、i18n service、site/home/models reader、preview、SEO/sitemap、next构建/运行配置、测试upstream及真实服务验收同变。

新公开接口按页面聚合，metadata/body调用同一请求内reader；不再维护旧全局snapshot。不能把旧分页扫描去掉snapshot后继续扫描，完整模型索引与sitemap使用一致导出。

`models/service/payload`移除，服务端读取归`models/service/cms`；相关测试、公共导出、架构检查、vitest覆盖率路径同步迁移。沿用现有server-only与显式公共入口，不在前端导入CMS/数据库实现。

UUID用于关系和模型去重；模型目录与详情不提供收藏功能。CMS 的「业务模型 ID」字段 `modelId` 应与 Core 模型目录响应的 `data.model` 完全一致，不填写 Core 的 `modelId`。客户端以 CMS 的 `modelId` 作为 `model` 查询 Core 模型目录；在线试用优先使用目录返回的 `data.model`，未取得该值时使用 CMS 的 `modelId`，执行请求字段为 `model`。普通站内链接归client，媒体绑定归CMS，不能统一粗暴重写所有根相对URL。

## 3. 真实试用保护

文本复用StudioPanel、会话、Key选择、估算、提交/lookup、run轮询、partialText、终态和历史。图片/视频复用MediaStudioPanel的独立参数、提交/lookup、任务状态及受控媒体。语言切换不得清空会话或重新提交计费意图。

详情参数表展示 CMS 维护的说明、限制、可选项和默认值。示例与资料参数预设分别维护。真实执行依据Core已实现的core.chat、core.image-tasks、core.video-tasks、core.music-tasks、core.transcriptions。MiniMax H3及Seedance2.5复用视频任务入口，音乐与ASR复用MediaStudioPanel；向量保持资料展示，不注册虚假执行器。ASR文件、音乐产物、任务目录与计费规则以Core实时合同为准。

## 4. UI与消息

模型详情接入区提供入口/调用方式/场景/语言切换、代码复制、给agent的接入说明、文档链接。保留既有Base UI、Tailwind、可见焦点、窄屏/RTL与组件分层。

内容与UI译文消费new-cms；代码保留消息键、ICU参数和渲染合同。interface显式协商messageContractVersion。建议延续同语言内置界面容灾；模型和真实业务数据不能补造。技术声明与本站可调用范围分别展示，未填写请求示例时仍可发布资料模型。

模型整文档原子发布，contentLocales指定完整翻译，metadata/body共用聚合reader。新CMS原生localeSource支持无需重建新增语言。sitemap与完整索引按start/item/end、计数和摘要验证完整导出，拒绝部分结果；公开使用文档统一链接 `docs.oneaster.ai`。

预览改用CMS短期持久grant，client同源BFF转发私有媒体读取；不把client域cookie当CMS域凭据。ONEASTER_CONTENT_ORIGIN为唯一CMS来源，移除CMS_URL/CMS_PREVIEW_SECRET；Core配置保持独立。

## 5. 验证与工作区

实施工作区 `/Users/wrr/.codex/worktrees/oneaster-client-implementation/oneaster-client`，分支`codex/new-cms-client-implementation`，基线6226d7b。client现锁Bun1.4.3，不随本次擅自升级。修改Next代码前读安装版本docs。

按项目真实脚本完成lint/typecheck/build/test与受影响e2e。保留有效旧行为测试并迁到新合同；新reader仍满足原目录的perFile覆盖率门禁。新增跨仓旅程直接连接真实new-cms和隔离数据库。

方案已通过独立审查并获用户确认；开始实现，检查结果随验收更新。用户已授权完成验证后提交、push及合并main；部署未授权。


## 6. 切换与原生边界

兼容窗口为零；切换后只保留v1公开协议、opaque预览及v6消息。通过ContentReadError、明确空状态、完整导出失败和私有撤销未确认状态观测。回滚须协调成对CMS/client版本并恢复对应已验证构建，本次不迁移旧数据、不保留双读入口。

原生行id在array/blocks中保留，媒体sourcePath使用稳定行UUID；relationship/upload hasMany保留数组位置。参数元数据的null是未配置，场景values的显式null不是默认值。native富文本只注册text/paragraph/heading/list/listItem/link/media/relationship；未知节点拒绝，heading渲染h2、list渲染ul。

XML 使用普通 Route Handler 输出 `/sitemap.xml` 和按页面、模型、博客划分的 XML。客户端验证完整 CMS 导出后按公开路径分类。全量导出不可用、遇到容量冲突或流校验失败，或分类超过 50,000 个地址时，索引在验证第 0 桶后列出 CMS 编号分片。每个编号文件独立验证对应分桶并应用相同的公开路径规则。索引只声明分片地址，页面 `<lastmod>` 取 CMS 发布时间。私有媒体只允许公开媒体合同中的安全 MIME，并设置 nosniff。

公开英文地址省略 `/en`，旧前缀地址永久跳转，其他语言保留各自前缀。英文首页请求直接进入英文路由，免去匹配阶段的 CMS 语言读取。CMS 发布记录的语言路径仍用于验证 CMS 数据，客户端在输出 canonical、`hreflang`、站点地图、RSS（`/blog/rss.xml`）、动态 OG 图（`/api/og`）、`/llms.txt`、`/llms-full.txt` 及 JSON-LD `@graph` 时映射到公开地址。有可索引英文译本时，`x-default` 使用该译本的规范 URL。`next.config.ts` 通过 `htmlLimitedBots` 为主流搜索引擎与 AI 抓取器返回完整同步 HTML。所有站点环境的 `robots.txt` 当前仍使用 `Disallow: /` 阻止全站抓取。站点地图通过 `/sitemap.xml` 供直接验收。

`/about` 读取站点单例的品牌和介绍。页脚入口使用 CMS `footer.groups` 中指向 `/about` 的本地化链接，官方渠道由 `footer.socialLinks` 发布。首页请求示例沿用 `apiAccess.examples` 与模型接入发布。`modelSelection` 和 `useCases` 为首页发布记录的可选区块，各包含 `title`、`description` 及 `items`（每条包含稳定 `id`、`title`、`description`）；旧发布记录缺省时不渲染该区块。博客列表及文章通过本地化的 `/blog` 路由展示。

## 7. 媒体产物读取

视频产物允许经认证的 MiniMax/Hailuo HTTPS 链接和精确主机 `algeng-video-infer.oss-cn-shanghai.aliyuncs.com` 的临时 MP4；不允许其他 OSS bucket、相似域名、凭据、端口或非 HTTPS。只读原 task 的产物，不因轮询失败重新提交生成。

## 模型详情、报价与试用

CMS 负责已发布模型、说明、规格、作品、价格说明与请求示例。Slug 用于读取模型文档。详情页、首页、目录、价格页和创作页使用文档中的 Model ID 精确匹配 Core。仅在业务可用且支持当前操作时引导真实调用。报价以 Core 返回的币种和单位展示，未确认的报价不能显示为免费。内容示例只负责展示与复制，按 exampleId 与 recipeKey 选择。示例可以为空。真实调用继续校验身份、模型一致性、操作和 Core 授权，历史读取保留原有身份及归属检查。

上线前在候选库切换 CMS 0043，同步两份内容契约并验证目录、详情、创作、历史与样例。保留旧库、迁移前备份及旧版应用。核对多语言发布与草稿、示例 ID、价格及能力，监测读取失败、价格缺失与试用拒绝。切换时成对更新服务并清理缓存，发生异常时停止写入、保存增量，使用对应的数据库快照和原版本成对恢复。
