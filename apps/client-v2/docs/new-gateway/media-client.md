# 新网关媒体客户端契约

接口基线为网关提交 `8e4c45d699a1011f5376e638287e857ffbcd2ca6`、`ONEASTER-KIE-MEDIA.md`、`ONEASTER-PLAYGROUND-FRONTEND-V1.1.md` 和 KIE 插件的实际 `IMAGES`／`VIDEOS` 参数定义。公开模型详情根据 CMS 与 Core 的能力挂载对应媒体面板，通过 `/api/playground` 调用。

| 能力 | 当前客户端行为 |
| --- | --- |
| KIE 图片 | 查询 facade 目录，以真实 `model_name` 发送 `/pg/images/generations`。同步响应支持 `b64_json` 和供应商 HTTPS URL 回退。结果仅保存在当前浏览器客户端实例，不写持久化历史。 |
| KIE PNG 编辑 | 验证 PNG bytes，根据同一 Core 目录和插件规格校验，向 `/pg/images/edits` 发送原始文件名、类型和 bytes 的 multipart，保留字段与文件顺序。 |
| KIE 视频 | `/pg/videos` JSON，以字符串 `seconds` 发送时长；保存公共任务 ID，查询 `/pg/videos/{id}`。BFF 提交返回 `202`、任务 ID 和签名回执。浏览器通过已认证的短请求查询该任务，回执绑定账号、网关、模型和任务。排队或执行中返回空 `202`，每次等待 3 秒后查询。临时断线和代理超时继续查询原任务，单轮观察最多 600 秒。完成后 BFF 用登录 Bearer 下载 `/content` 并返回 MP4，浏览器使用可撤销 Blob URL。 |
| 图片／视频长期历史 | 新接口无等价列表；现有不可用状态返回 `unsupported`，不伪造空列表或旧账本。最近请求通过本人 intent／request ID 恢复；没有长期历史列表。 |
| Motion Control | 现有表单只有旧任务 ID 引用，无法提供 MP4 bytes 与两份上传 receipt；返回不可用。不会把旧 ID 当临时 URL。 |
| 钱包音频／ASR | 网关明确没有 `/pg` 音频。native `/v1/audio/*` 需要推理 Key；符合语音端点条件的语音合成由用户提供推理 Key。音乐与语音转写尚无试用入口。 |
| 未知媒体参数 schema | 不借用别的型号参数或补造能力；目录未提供可用 schema 且不在固定 KIE 插件契约范围时返回不可用。 |

19 个 KIE 图片与 16 个非 Motion 视频型号按固定插件参数定义投影。目录必须声明图片 `image-generation` 或视频 `openai-video` 端点及 KIE plugin variant 才启用。管理员模型 metadata 的 `endpoints` 应使用端点到 `{path,method}` 的 JSON 对象；视频路径为 `/v1/videos`，图片路径为 `/v1/images/generations`。原生目录不会将类型数组补入公开支持端点。静态 schema 只描述该网关版本的实际协议参数，不是本地模型目录或启用开关。管理员价格来自原目录；没有可投影的数值价格时规格 `priceMicro` 为 null，真实版本字符串可保留，缺失版本为 null，生成仍然可用。

标准视频 JSON 没有旧 Core 预留、扣费、退款和结算字段；这些字段保持 null，UI 使用现有“未记录”文案。任务状态从实际原生生命周期映射，UNKNOWN／submission_uncertain 不视为失败退款。停止取消观察。工作区已有任务 ID 时可以继续查询同一任务。

每次明确的新生成在浏览器创建 UUID，并在发送前保存账号隔离的请求元数据。所有 `/pg` 生成 POST 带原始 Idempotency-Key，原始 JSON 字符串和参考文件在内存中保留。断线、恢复类 409 和刷新通过 `/pg/requests/by-intent` 或 `/pg/requests/{id}` 读取本人原请求；刷新不保存或重建私有输入。详细行为见 [Playground 请求恢复](playground-recovery.md)。

网关 URL 使用共享 prefix helper。生成、查询、内容请求不跟随重定向，不缓存，登录 Bearer 不放在 URL。供应商图片 URL 下载使用 credentials omit，不携带本站 Authorization。响应大小与下载大小受限，任务 ID 不能包含路径、查询或 traversal。原生 success:false、HTTP 错误和异常响应不会被投影为成功。

本地验收覆盖原生请求／响应、KIE schema、PNG 引用、同步图片实例边界、视频任务与内容、错误和 Retry-After、取消／超时／读取器清理、BFF Origin 和所有者绑定以及现有 UI 回归。线上商户渠道、真实付费生成和发布不在本次本地验收范围。

身份验证使用 canonical 网关 URL issuer，并保留已保存的本地 UUID issuer；owner 与 issuer 继续精确绑定，任务 ID 验证独立。GPT Image 2／2.5 的每个分辨率过滤插件拒绝的宽高比。Lite Seedance 的现有固定摄像机选项通过标准 decoder 支持的 metadata.camera_fixed 发送，省略时沿用原生 false 默认值。供应商图片 URL 回退响应在失败和成功读取后清理未锁定的响应体。详情和执行服务使用同一能力投影。显式发布的时长列表与每个分辨率的插件时长取交集。

媒体 submit 的服务端目录、能力、文件验证与同步生成共用 600 秒执行期限，与最多 10 秒的认证请求期限独立。浏览器 submit 期限为 630 秒，涵盖 BFF 认证与请求体读取余量；普通读取保持短期限。调用方取消、响应体清理与禁止自动重发仍适用，详见 [执行期限](client-integration.md#执行期限)。
