# Client 作品预览与做同款

## 内容与版本归属

所有产品内容来自 new-cms，执行能力与价格来自 Core。CMS 管理发布版本；Client 读取并保留实际返回的 `contractVersion`、`versionId`，不要求它们等于某个写死的发布版本。公共 envelope 校验契约族格式、语言、修订摘要和数据结构；流式导出还校验帧内版本一致、数量、顺序和摘要。各内容读取器继续校验自己的必需字段和媒体关系。

CMS HTTP 读取使用 `no-store`，React 读取去重限于一次服务端请求。作品操作再次读取当前发布；选中作品的 `versionId` 与当前发布不一致时返回 409，用户刷新后重新选择。CMS 故障、空结果或缺少消息键不会使用本地产品数据兜底。

## 展示和交互

`/creative-hub` 显示跨模型作品，按可用宽度排列为一至三列。模型作品使用稳定作品 ID，单个模型内遵循 CMS 发布顺序。工作台下方的紧凑画廊按容器宽度排列为二至五列，完整预览保留作品原始比例。首页与文档通过只读作品投影使用同一内容；展示作品与可执行 recipe 分开。

预览弹窗展示完整媒体、来源、公开提示词与参数。preview 作品仅预览；remix 还必须具备完整 recipe、摘要、复用说明，以及当前 Core 支持的参数和参考素材能力。未知或不可用能力显示原因和刷新入口。

画廊图片和 poster 延迟加载，按 CMS 发布的宽高预留展示空间，避免加载时把创作区推离视口。桌面端在「我的创作」加载更多时为上方的切换标签保留滚动空间。视频仅在可见且激活时挂载，静音播放，同时只激活一个；离开、关闭、打开弹窗、页面隐藏或减少动态偏好切换时暂停。弹窗视频由用户控制。媒体观察器、事件监听和异步任务随组件销毁清理。

从创意中心进入 `/studio?model=…&kind=…&showcase=…` 时，图片或视频工作台在身份恢复后重新核验可执行配方并填入草稿，允许撤销。缺少可执行配方时进入预览。带 `continuation` 的返回链接始终优先恢复私人草稿，避免重新套用模板。音频链接定位对应的发布试听样本。以上操作均不会触发生成请求。

## 公共 BFF

`GET /api/creation/showcase` 接受且仅接受各一次的 `locale`、`modelSlug`、`versionId`、`showcaseId`。`GET /api/creation/showcase-reference` 另外要求 `referenceId`。语言必须已启用，标识符与模型 slug 必须通过格式校验。两个入口都不要求登录，不向上游转发 Cookie 或 Bearer。

manifest 返回 `modelDocumentId`、`modelVersionId`、`modelId`、`showcase`、以 bindingId 为键的 `media`、`capabilities`、`rates` 和 `availability`。响应上限 256 KiB。Core 不可用时保留公开作品并返回不可用能力、空价格；不能据此执行生成。

reference 只读取当前作品 recipe 声明的原始输入。下载地址由配置的 CMS origin 与 bindingId 组成，不采用内容提供的 URL，不跟随重定向。下载校验 PNG/JPEG/WebP MIME、实际字节长度、SHA-256、头部尺寸和 CMS 尺寸；单文件最多 8 MiB、单边最多 8192、像素总数最多 16777216。输出媒体不能作为输入替代。响应使用 `no-store` 与 `nosniff`。

BFF 总超时 15 秒，连接和读取接受取消。错误统一为 `{ "error": { "code": "..." } }`，包括无效查询 400、缺失作品或引用 404、版本改变 409、仅预览引用 422、限流 429、无效引用 502、上游不可用 503 和超时 504。有效的数字或 HTTP 日期 `Retry-After` 会转发；响应不暴露上游内部错误。

## 原子应用与撤销

点击做同款时重新获取 manifest，即使 recipe 没有图片输入也会验证当前发布和能力。校验 canonical recipeHash 后最多并发准备两个原始参考文件，总准备时限 30 秒；浏览器解码、必要的 PNG 转换全部成功后一次替换提示词、全部模式参数与输入槽。

准备阶段不上传、不提交生成。关闭、切换预览作品、手工编辑或卸载会取消准备；切换到“我的作品”时保留广场 DOM 和布局测量，但通过失活清理取消父草稿的真实准备请求并停止视频预览。父组件正常渲染和 preparing 更新不取消有效应用。迟到响应不能覆盖草稿，旧应用回调也不能关闭新预览或恢复旧焦点；失败或取消的卡片应用保留用户当前焦点，不聚焦历史预览按钮。任何失败保留原草稿和已有撤销快照。撤销恢复提示词、参数、文件、能力、价格、预设和来源。手工编辑将来源标记为 modified，复用历史输入清除旧作品来源。提示词按 Unicode 码点计数，上限 20000，提交保持原始空白。

图片和视频缺少 Core capabilities 时，不把草稿判定为配方不支持。可用性未知时展示可用性检查失败原因，允许用户点击生成触发非计费的路由刷新；此次点击不上传输入、不提交生成。明确不可用时展示不可用原因并禁用生成。只有取得真实 capabilities 后，才用模式与参数支持情况阻止不兼容草稿。能力恢复后，即使当前草稿尚无有效生成参数，也显示真实能力对应的配置控件，允许用户明确选择分辨率、比例与时长。已选档位撤除时同样保留提示词并允许手动修正，补全前继续禁用生成，不自动换档或提交。

Core 刷新不改写草稿的显式模式、参数、字段是否存在、文件或输入角色。删除已选模式、分辨率、比例、时长或布尔参数能力时，界面保留原稿并阻止生成；新出现的布尔参数也不自动补为 false，需用户明确选择。false 与未选择分别保留，撤销及内存往返仍恢复完整草稿，提交始终以当前能力校验并使用当前价格。首屏仅支持图生的模型初始化为图生，后续刷新不自动切换模式。尾帧能力仅来自公开模型详情的 `media_capabilities.supports_last_frame`；缺失或模糊值为未知，不推测模型名称或私有能力。

## 登录和充值往返

共享语言布局内的 Provider 仅在内存保存一个草稿，含 File 引用，30 分钟过期。URL 仅携带随机 continuation nonce 和公开模型、作品标识，不携带提示词、参考文件、价格或来源内容。显式点击登录或充值入口才建立往返草稿；取消入口不触发生成。

恢复匹配 nonce、模型、语言和账号 issuer，消费一次。匿名登录往返可绑定首次登录账号；登出、切换账号或 issuer 清理内存。重新加载、新标签页或过期后显示无法恢复或已过期提示。浏览器返回可恢复同一标签页中的草稿；充值返回重新读取钱包。恢复后仍须显式点击生成。

## 来源与事件

来源仅包含 `modelDocumentId`、`modelVersionId`、`showcaseId`、`recipeHash`、`applyId`、`modified`。BFF 尽力验证当前 CMS 发布，合法来源编码为最多 1024 字节的 base64url `X-OneAster-Creation-Source`，只附于首次原生生成 POST。无效来源忽略，不影响合法自定义输入；它不进入 nativeBody、计费计算或 intent 指纹。已有请求恢复读取 Core 返回的可选合法来源。

浏览器通过 `oneaster:creation` CustomEvent 发出 `artwork_impression`、`artwork_preview`、`recipe_applied`、`generation_submitted`、`generation_result`、`result_downloaded`。事件包含公共标识和关联 ID，不包含私有提示词、参考图片或账号信息。这里只提供事件接口，没有新增采集服务。

## 验证装置

冻结的 CMS 消息与作品资源只用于测试。正常浏览器测试使用仓库本地 upstream；真实 CMS 联调使用 `ONEASTER_E2E_SHOWCASE_CMS_ORIGIN=http://127.0.0.1:<port> bun run test:e2e --config=playwright.showcase.config.ts`，只允许 loopback HTTP origin。该装置使用真实 CMS、Client 和 BFF，以及独立的 Core 目录测试服务，不证明真实付费生成或作品授权。

`bun run test:e2e e2e/creation-video-preview.spec.ts` 使用本地可播放视频验证真实媒体播放和动态偏好切换。`bun run test:e2e --config=playwright.media.config.ts` 以可见 Chromium 验证真实标签页隐藏产生的暂停行为，需要可用桌面会话。CMS 联调中的 MP4 头部测试数据不能用于视频播放验收。其余单元、集成和浏览器检查按仓库脚本执行，具体结果记录在交付证据中。
