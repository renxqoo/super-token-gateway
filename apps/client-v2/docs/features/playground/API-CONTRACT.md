# Playground 媒体前后端联调契约

状态：本次 client 拟定的消费者协议，由用户安排后端实现与联调；不代表线上接口已部署。仅实现 client/CMS，不修改 Gateway Go、TS facade、插件或数据库。本文件不指定后端语言、表结构、资产存储或资金算法。需求与验收见 [SPEC.md](./SPEC.md)，实施状态见 [TASK-PLAN.md](./TASK-PLAN.md)。已实现的参考上传、钱包音频、整批结果与恢复协议见 [MEDIA-HTTP-IMPLEMENTATION.md](./MEDIA-HTTP-IMPLEMENTATION.md)。

## 通用规则

- 文本会话/20 轮在前端 IndexedDB；文本预算本地估算，不新增 token-budget 接口。媒体历史权威在后端，不以 task 列表扫描或本机媒体历史替代。
- 以下 `/pg/generations`、`/pg/capabilities` 和尾帧字段是待后端对齐的新契约；其他 `/pg` 钱包/原请求恢复/artifact 协议沿真实现有实现。后端使用登录账号身份，前端 BFF 使用已有会话认证；不接收 owner/user_id 选择器，不要求用户 Key。
- 私有 API 成功/失败均 `Cache-Control: private, no-store`；列表、详情、内容、能力和恢复读取不生成、不预占、不结算，不推进付费供应商轮询。重复/未知 query 参数拒绝；标识/path segment 按组件编码，禁止 `..`、路径注入和任意 URL 代理。
- 时间为 Unix 秒；未知可选时间为 null。模型使用精确 Core 调用 ID，不能用 CMS slug、显示名、alias 推断。状态与产物可用性分离，未知不等于失败，提交 202 不等于生成成功。
- JSON 错误统一 `{ "error": { "code": "stable_code", "message": "safe message" } }`；message 脱敏，不含 provider URL、Key、receipt、private_data 或响应原文。BFF 允许读取真实已核实的既有错误格式，但对浏览器输出统一安全错误。
- 对每次请求重新授权 owner；其他 owner 与不存在资源使用相同 not-found。issuer 由对应认证服务隔离，client scope 随 issuer/owner 切换取消旧读。

## 后端历史列表

```http
GET /pg/generations?model=<exact-core-id>&kind=image|video|audio&source=playground&limit=20&cursor=<opaque>
```

`model/kind/source` 必填；`source` 仅 `playground`；limit 默认 20、1–50，cursor 首次省略。后端在分页之前同时过滤认证 owner、精确 model、kind、source，不返回开发者 API、其他模型或其他人的资源。游标 opaque 且绑定上述维度和 owner，基于稳定排序续读；`next_cursor=null` 是末页。页间新任务不能导致旧项重复或丢失，前端仍按 id 去重。禁止 client 先取一页 native tasks 再过滤。

```json
{
  "items": [
    {
      "id": "request_opaque_id",
      "request_id": "request_opaque_id",
      "model": "native-model-id",
      "kind": "image",
      "source": "playground",
      "operation": "image.generate",
      "status": "succeeded",
      "created_at": 1794268800,
      "updated_at": 1794268801,
      "task_id": null,
      "prompt_excerpt": "Original prompt excerpt",
      "input_available": true,
      "artifacts": [
        {
          "key": "image-0",
          "type": "image",
          "mime_type": "image/png",
          "content_url": "/pg/generations/request_opaque_id/assets/image-0/content?model=native-model-id&kind=image&source=playground",
          "availability": "available",
          "expires_at": 1794355201
        }
      ],
      "failure": null
    }
  ],
  "next_cursor": null
}
```

字段语义：

| 字段 | 约束 |
| --- | --- |
| id / request_id | 同一已有执行请求身份，二者相等；不新增计费账本。异步 task_id 可独立非空，不能拿 task ID 冒充 request ID |
| kind | image/video/audio；ASR/翻译也归 audio |
| operation | `image.generate`、`image.edit`、`video.text-to-video`、`video.image-to-video`、`audio.speech`、`audio.music`、`audio.transcribe`、`audio.translate` |
| status | `queued/running/succeeded/failed/unknown`；以原执行证据为准 |
| prompt_excerpt | 最多 200 Unicode 字符的真实摘要；无可用输入为 null，不塞完整响应 |
| input_available | 是否能取得可信输入快照，false 时详情 input 为 null |
| artifacts | 当前这一次生成的完整产物描述，多图/多首不裁成第一项；queued 时可以空，不用空占位模拟产物 |
| artifacts.type | image/video/audio/text；ASR/翻译输出 text，不能标 audio |
| availability | `pending/available/expired/unavailable/failed`，独立于生成 status |
| content_url | 只有 available 才非空；仅受限 `/pg/generations/{id}/assets/{key}/content` 或现有 `/pg/tasks/{taskId}/artifacts/{key}/content` 路径，不含 provider 地址 |
| expires_at | 真实期限或 null（未知），null 不等于永久保存；前端不造 24 小时期限 |
| failure | null 或 `{code:"generation_failed",message}`，message 在 BFF 固定脱敏，不透传上游响应 |

同步与异步都应被同一目录覆盖。不能用 `/pg/requests` 的 4 MiB/24h replay 代替完整持久历史；后端存储/期限如何实现由后端负责。历史目录失败返回错误，不返回假空数组。

## 后端历史详情与内容

```http
GET /pg/generations/{id}?model=<exact-core-id>&kind=<kind>&source=playground
```

详情返回一条完整列表项，增加 `input`。再次校验 owner/model/kind/source，不依赖先前已成功读取列表；跨 owner 与不存在均 404 `generation_not_found`。

```json
{
  "input": {
    "prompt": "Original complete prompt",
    "settings": { "resolution": "720p", "duration": 5 },
    "reference_assets": [
      {
        "key": "first-frame",
        "role": "first_frame",
        "index": 0,
        "name": "frame.png",
        "mime_type": "image/png",
        "content_url": "/pg/generations/request_opaque_id/assets/first-frame/content?model=native-model-id&kind=video&source=playground",
        "availability": "available",
        "expires_at": 1794355200
      }
    ]
  }
}
```

以上只展示新增 input 部分，实际响应同时包含列表项全部字段。input_available=false 时 input=null。settings 为经该操作白名单规范化的 snake_case scalar 字典；不包含 model、prompt、metadata、Key、receipt、base64 或 provider 字段。role 为 `reference/first_frame/last_frame/audio_input`，同类按 index 保序。无文件 byte 可恢复时保留失效描述，不能假称复用成功；重新生成须重取合法文件/上传凭证，不把历史 receipt 当永久授权。

```http
GET|HEAD /pg/generations/{id}/assets/{asset_key}/content?model=<exact-core-id>&kind=<kind>&source=playground
```

用于同步产物和参考内容；异步可用现有 artifact 内容端点，但仍必须 owner 授权。返回真实 MIME、Content-Length、下载文件名；媒体播放需合法 HEAD/Range/206/416 语义。不可把上游 HTML 错页作为媒体。pending→409，expired→410，缺资源→404，暂时不可读取→503。归档期限、存储清理由后端决定并反映 availability/expires_at，不能强行由 client 承诺。读取过期结果不重新执行原请求，既有 intent guard 仍阻止重复扣费。

## 尾帧能力与执行参数

```http
GET /pg/capabilities?model=<exact-core-id>
```

```json
{ "model": "native-model-id", "supports_last_frame": true, "audio_operations": [] }
```

audio_operations 可省略，提供时为已确认的 music/speech 操作数组，视频模型可为空；省略时不声明补充音频能力。标准转写、翻译与语音仍由真实目录端点及 CMS 交集决定。model 必须与查询精确相等。false 表示该模型已有确认且不支持；端点未部署/超时/错模型/缺字段是 unavailable，不能强转为成功 false。后端只有在当前真实 adapter 和模型实际支持字段映射后才能返回 true；供应商文档/捕获支持不等于当前网关支持，不能按名称含 keyframe 猜测。

client 结合 CMS 已发布模式与 capabilities 开放尾帧。首帧必填、尾帧可选；无首帧不能单独提交尾帧；交换首尾后分别上传/验证新角色。capability 未就绪保留用户草稿与未就绪反馈，不能暗传字段给旧 adapter。

当前客户端视频使用 `/pg/videos` JSON。普通单首帧生成使用 `input_reference`。Motion Control 同时发送 `image_receipt`、`video_url` 和 `video_receipt`。首尾帧模式发送两帧的 URL 和凭证，如下所示。尾帧字段不放 metadata。图生视频省略 aspect_ratio。

```json
{
  "model": "native-model-id",
  "prompt": "Original prompt",
  "resolution": "720p",
  "seconds": "5",
  "input_reference": "https://trusted-upload.example/first.png",
  "image_receipt": "opaque-first-receipt",
  "last_frame_reference": "https://trusted-upload.example/last.png",
  "last_frame_receipt": "opaque-last-receipt"
}
```

示例仅为联调字段，不是生产上传地址。尾帧 URL 与 receipt 成对；缺一、错图、过期、只有尾帧或模型不支持均拒绝。不支持模型返回 422 `unsupported_last_frame`，不能静默丢弃后执行。后端若转交 KIE generic adapter，可在其内部将首尾字段映射为 image_url/image_receipt 与 last_frame_url/last_frame_receipt；当前客户端不并发发送两种视频协议。

客户端先调用认证 `POST /api/playground/references` 上传当前 PNG，再冻结生成 UUID/nativeBody。返回素材含 BFF 独立 proof，绑定 owner/issuer/model/operation/role 及全部上传字段；proof 仅用于 BFF 执行重验，不进入 Core nativeBody。完整请求/返回及限制见媒体 HTTP 实现文档；重试原意图不得重新上传更换 receipt。

已存在图片预上传 `/oneaster/v1/media/references` 不改字段名；读取真实 url/mime_type/尺寸/receipt/expires_in_seconds，合法 JPEG/WebP 在浏览器转 PNG 后上传。历史参考复用必须先授权读取有效内容，再按执行路径重取 receipt。

BFF 以凭证的 `expires_at` 和 BFF 收到凭证时加上 `expires_in_seconds` 两者中较早的时间作为引用到期时间。BFF 拒绝已过期凭证，生成时继续发送原始签名凭证。

## client BFF 映射

BFF 只作认证、公开发布绑定、校验、安全投影和媒体代理，不把新后端历史自行存到 CMS 或本地。下列是本次明确的 client 路由：

| client 路由 | 转发后端 |
| --- | --- |
| `GET /api/playground/generations` | `/pg/generations` |
| `GET /api/playground/generations/{id}` | `/pg/generations/{id}` |
| `GET|HEAD /api/playground/generations/{id}/assets/{key}/content` | 对应受限 generation asset 或该 generation 已验证的 task artifact 路径 |
| `GET /api/playground/capabilities` | `/pg/capabilities` |
| `POST /api/playground/references` | 预检后向 `/oneaster/v1/media/references` 发送 PNG 字节 |

每条接收 `modelSlug/locale/expectedModelId`；history 另有 `kind`，列表可有 `limit/cursor`。BFF 校验当前公开发布绑定后确定精确后端 model，source 固定 playground，不从浏览器接受 owner/source 绕过；传入 ID 不一致要求刷新。客户端 kind 与当前 Playground/发布匹配。locale 只用于内容绑定，不参与模型历史分区。

BFF 对上述 DTO 白名单解析/验证后将 content_url 改成同源 client 路由；浏览器不见 Core origin、provider URL、凭证或 receipt。asset 请求先读/重验对应 generation 及 key，限定允许路径，不允许 query 传任意 URL 或他人 taskId。响应中的模型/kind/source、id/request_id、引用顺序与能力 schema 不匹配属于 invalid upstream response，不能宽松吞掉变空历史。

BFF 固定安全错误 envelope，保留浏览器需要的 HTTP 语义，使用既有认证/错误处理机制提供消息契约。取消/切身份/模型/卸载传播 AbortSignal；旧响应不得覆盖新 scope。详情/复用/下载只读，原请求恢复沿既有请求 ID，不生成新 intent。

## 错误与未就绪处理

| HTTP / code | 含义与 client 行为 |
| --- | --- |
| 400 `invalid_generation_query` / `invalid_capability_query` | 非法或不匹配 query/cursor，保留上下文并反馈，不重试生成 |
| 401 / 403 | 身份失效/权限不足，取消旧读取；登录后只读重试，不自动生成 |
| 404 `generation_not_found` / `generation_asset_not_found` | 已部署详情/资源不存在或不属本人，显示不可用，不泄漏存在性 |
| 409 `generation_not_ready` | 尚未有可读内容，保持原任务，允许只读刷新 |
| 410 `generation_asset_expired` | 资源过期，保留历史/输入描述，依赖素材要求重选 |
| 422 `unsupported_last_frame` | 后端确认不支持尾帧，保留草稿，禁止静默丢弃后执行 |
| 429 | 读取受限，按真实 Retry-After 提示，禁止生成替代读取 |
| 503 `generation_storage_unavailable` / `generation_artifacts_unavailable` | 历史/产物读取暂不可用，保留重试状态，不是空历史 |
| 503 `playground_history_unavailable` / `playground_capabilities_unavailable` | BFF 归一化“端点未部署/未就绪或无合法响应”；不伪造空数组或 supports_last_frame=false |

新列表/能力路由的 404/405/501、非 JSON/畸形响应、网关 502/503/504、连接失败属于 endpoint unavailable。详情只有返回合法已定义 not-found envelope 才当单条资源缺失，普通 HTML/路由 404 属 endpoint unavailable。错误重试只重复读取；不知道结果不能自动重新执行。

## 联调证据边界

本次前端可在隔离 fixture/capture 上验证完整列表分页、详情、全部产物、参考复用、过期/未就绪、首尾角色与字段、身份/模型绑定及取消。fixture 仅是测试装置，不可成为生产 fallback，也不能证明后端真实 owner/source 过滤、持久归档、精确模型映射或资金去重实现。

用户安排后端就绪后联调：真实 session 的列表/详情/内容/能力、精确模型与来源、多产物与完整输入、尾帧实际映射、账号越权拒绝、跨设备读取、到期与原 intent 恢复。未联调的每项留作外部依赖报告；不因为前端构建和测试通过而宣称线上全链路完成。
