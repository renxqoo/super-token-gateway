# MiniMax 在线试用客户端

模型详情通过 CMS binding 的公开 modelId 与当前用户的 Core 模型目录匹配执行能力。文本使用 Studio；图片和视频通过 Media Studio 使用登录会话 Playground、钱包报价、稳定意图、任务轮询和历史，不准备 API Key。目录缺失或契约不合法时不提供执行能力。接口、持久化和旧 Key 记录只读恢复见 [登录会话在线试用](features/session-playground.md)。

视频比例、分辨率、每秒价格、时长、音频开关与生成模式来自 `/core/v1/model-catalog/detail` 的公开 capabilities 与 pricing.rows。音频影响价格时保留对应规格，不支持音频的型号省略 generate_audio。纯图生与 Motion Control 根据目录提供参考图、参考视频、朝向和时长输入，参考模式省略比例与固定镜头。图片按分辨率提供独立比例和单张价格，并支持目录声明的编辑模式。参考图可引用当前 Playground 已结算 PNG 任务或上传 PNG，边界及恢复规则见 [图片与视频能力](features/media-capabilities.md)。

当前 Core 会话 Playground 契约只提供文本、图片和视频，没有音乐或语音转写生成端点。音乐、转写工作区不提供新生成，已有任务仍可查询。存量音频意图保留 hash、时长和语言以便只读核账，不保存原始音频字节，也不转换成钱包消费。

任务产物仅在 success 且 settled 时显示。音乐历史使用经 SHA-256 与大小校验的私有 MP3 Blob；转写历史显示安全纯文本；视频仅使用 Core 已验证的 HTTPS 供应商媒体来源。Blob URL、媒体播放、轮询、文件读取、网络请求和事件监听在切换身份、模型或卸载时清理。

受控任务 JSON 与意图恢复上限为 128 KiB。转写历史每页 1 项，转写 JSON 响应上限 8 MiB；其他媒体 JSON 上限 2 MiB。取消只停止本地连接和观察，不代表供应商执行或计费已取消。真实接入历史验收记录见 [MiniMax 验收](features/media-studio/MINIMAX-ACCEPTANCE.md)。
