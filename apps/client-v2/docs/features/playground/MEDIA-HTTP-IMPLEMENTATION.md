# Playground 媒体 HTTP 实现

媒体执行使用当前账号的 Core 原生登录会话；BFF 不接收推理 Key。CMS 发布规则与 Core 目录交集通过后，才发送上传或付费请求。标准文本恢复仍重放原始 SSE，媒体恢复只读原意图、原任务与原响应。

## 参考 PNG

`POST /api/playground/references` 接收身份头和 multipart：`payload` 包含 `locale/modelSlug/expectedModelId/operation/role`，`reference` 为一份 PNG。operation 为 `image.edit` 或 `video.image-to-video`；图片 role 为 `reference`，视频 role 为 `first_frame/last_frame`。

BFF 校验原 multipart MIME、PNG 签名、IHDR、非交错、分块完整性、每文件 8 MiB、每边 8192、总像素 16777216。Core 上传端执行完整 PNG 解码、CRC 检查、重新编码和元数据移除。上传前读取真实 `/oneaster/v1/media/capabilities`。BFF 向 `/oneaster/v1/media/references` 发送 `image/png` 原始字节。

成功返回 HTTP 201 `{reference:{url,mime_type,size_bytes,width,height,receipt,expires_at,role,proof}}`。`expires_at` 使用 Core receipt 的真实 UNIX 秒有效期，并验证它和上传响应全部素材字段一致。Core 可能重新编码，因此返回大小使用 Core 真实值。

`proof` 使用既有会话签名密钥，绑定账号、issuer、模型、operation、role、URL、MIME、大小、宽高、Core receipt 和有效期。执行逐份验证签名；浏览器不能通过伪造 URL、Core envelope、角色或模型绕过。proof 不进入 nativeBody，Core receipt 只进入相应原生字段。上传结束后 UI 才冻结 nativeBody 和 UUID；同意图重试保留原 URL 与 receipt。

## 图片与视频

图片编辑调用 `/pg/images/edits` 的 JSON，`image` 为顺序不变的上传 URL 数组；不向 KIE 发送原始图片 multipart。参考数量以实际 KIE schema 为准，最多 16。图片生成调用 `/pg/images/generations`。完整批次都被验证、解码和安全投影，最多 32 项、总字节 128 MiB，每份图片最多 24 MiB。供应商图片 URL 仅允许既有 KIE HTTPS 域名，下载不携带钱包或 Cookie。

视频调用 `/pg/videos` JSON。普通单首帧生成通过 `input_reference` 发送已验证的 URL。Motion Control 和首尾帧模式还发送 `image_receipt`。尾帧使用 `last_frame_reference` 和 `last_frame_receipt`。尾帧只有 CMS 允许图生视频且 Core 对该模型声明 `supports_last_frame:true` 时才能发送。图生视频省略 aspect_ratio。

## 音频

标准语音调用 `/pg/audio/speech` JSON，固定 `response_format:mp3`。标准转写、翻译调用 `/pg/audio/transcriptions`、`/pg/audio/translations`，由 BFF 用真实文件构造 multipart `file`；转写可传 language，翻译不传 language。结果只投影文本。

音频文件上限 **25 MiB 是本次 BFF 定义的保护上限，不是 Core 声明的上限**。接受 MP3/MPGA、WAV、FLAC、OGG、M4A/MP4、WebM，并验证文件扩展、multipart 原声明 MIME 与实际文件头。对应 MIME 为 `audio/mpeg`（MP3 也接受 `audio/mp3`）、`audio/wav/audio/x-wav/audio/wave`、`audio/flac/audio/x-flac`、`audio/ogg`、`audio/mp4/audio/x-m4a`、MP4 的 `video/mp4`、WebM 的 `audio/webm/video/webm`。Bun FormData 会猜测文件类型，因此声明 MIME 从原 multipart 头读取。

KIE 音乐只启用实际 adapter `ai-music-api/generate`；KIE 语音只启用 `google/gemini-3-8-flash-tts`。必须有启用用户组及 `billing_plugin_variants.plugin_key=kie`。其 generic task 不要求标准 endpoint_types 非空。标准音频必须有启用组、对应 endpoint type 与 metadata 的精确 POST 路径交集。

KIE 调用 `/pg/tasks/kie`。音乐使用 `audio.mode:music`、V6/V6_MINI/V6_WILD、布尔 custom_mode/instrumental 及 style/lyrics/title；style 或 lyrics 至少一个非空，自定义模式要求 title。语音使用 `audio.mode:speech`、经过实际 adapter 白名单验证的 voice 和 instructions。不会通过名称相似性启用未知模型。

## 结果、观察与恢复

同步多项结果为 `{items:[{type:'image'|'audio',mime_type,data:base64}]}`；转写/翻译为 `{items:[{type:'text',mime_type:'text/plain',text}]}`。兼容现有单项图片、视频和标准语音原始媒体响应。不会返回供应商 URL、私有字段或凭据。

异步视频返回 HTTP 202 `{taskId,proof}`；KIE 音频返回 `{taskId,proof,kind:'audio'}`。观察使用 `GET /api/playground?video=<taskId>&model=<model>&proof=<proof>&kind=audio`，视频可省 kind。proof 绑定账号、issuer、模型、taskId 和 kind。

异步媒体的结果读取由 BFF 控制等待时限，浏览器在主动停止、切换工作区或卸载时中止读取。开发代理转发 HTTP 请求时无额外空闲时限，客户端断开后关闭对应的上游连接。

生成 POST 在校验阶段跟随浏览器连接，向 Gateway 提交后使用 BFF 自身的请求时限。停止等待或离开页面后，BFF 继续处理当前生成响应并读完文本流，Gateway 按原 intent 记录结果。浏览器恢复时读取同一 intent 或任务。

音频读取原 `/pg/tasks/{id}`，SUCCESS 后取 `/artifacts`，逐一从经过认证的固定 `/artifacts/{key}/content` 路径读取全部音轨，忽略上游 content_url。UNKNOWN、404 和失败不会重新提交。停止观察会清理本地计时器和等待，不表示取消供应商或退款。

恢复 metadata 使用现有 Core `result_available` 布尔和受限 task_status_url。BFF 全字段白名单投影，`response` 仅含 status/content_type/complete；不返回保存的供应商正文。`result=1` 才解码并安全投影原响应。标准语音恢复读取原 `encoding:base64`；KIE 恢复重签原任务观察 proof。所有响应保持 private/no-store。

媒体历史索引由后端提供，本实现不创建本地媒体历史或故障 fallback。尾帧补充能力端点和媒体历史索引仍需后端部署后联调。
