# OneAster 作品瀑布流与做同款设计

状态：设计与实现合同，实施和未通过门禁见 [showcase-execution.md](showcase-execution.md)。日期：2026-11-12。本文定义 CMS、Client 和必要 Core 配套改动；不代表线上已经提供相应字段、接口或草稿恢复能力。调查依据和线上盘点见 [showcase-investigation.md](showcase-investigation.md)。创作中心说明及设计入口见 [spec.md](spec.md)。

当前Git交付范围限定为CMS与Client。下文Core新增尾帧声明与来源持久化属于此前配套设计，本次不推送Core；Client对缺失声明按未知处理，作品来源不宣称已在Core持久化。

## 1. 产品目标与已确认决定

首要目标是帮助新用户完成第一次成功生成，并转化为实际按量消费。作品配方公开免费；查看、预览和填入配方不要求登录，实际生成要求登录并由 Core 计费。“做同款”表达复用生成配方，不保证像素、构图或视频内容完全相同。

用户已确认：重构模型内的 `showcase`，按类型区分内容；创作页右侧使用当前模型的作品瀑布流；支持文生图、图生图、文生视频和图生视频；图生必须有完整原始参考素材；资料不完整的作品只允许预览。“做同款”只填入左侧，保留撤销，等待用户明确点击生成。

同一作品允许从仅预览编辑为可做同款，也允许反向修改。编辑时保留作品 ID，先修改草稿并验证；只有发布成功才改变公开行为。反向切换不撤销已提交任务或已下载的公开素材。

第一版不建立独立作品集合，不跨模型聚合推荐，不增加用户投稿、收藏、评论、作品收费、并发生成或公开用户私有成果。音频、文本和无媒体示例保留原有消费场景，不进入图片／视频瀑布流。不调整首页视觉。

### 1.1 商业假设与内容供给

可复用、费用可理解的真实作品预计能降低空白输入门槛；效果需由实际生成和消费数据验证，不预设转化提升百分比。

作品标题描述用途，例如商品展示、人物场景或镜头运动。模型名称作为辅助信息。运营按用途多样性、实际可执行性、费用可理解程度和参考素材可替换程度选择作品，不以昂贵调用或虚构热度排序。

排序直接采用 CMS 数组顺序，后台可拖动调整；运营把已验证可做同款的作品优先安排。客户端不私自重排；仅预览卡明确标识。只有一件作品时保留正常卡宽，不复制作品填满空间。

目前线上 25 个视觉模型各有一件示例，全部缺提示词和参数，不能直接形成可复用供给。启用首批做同款前，内容运营负责人必须交付至少一件文生图、一件图生图、一件文生视频和一件图生视频的真实、已授权、已验证配方；这是四条功能路径的内容验收条件，不要求全部模型同时具备作品。

## 2. 系统职责与不变量

| 所有者                          | 权威状态与职责                                                     | 失败责任                                                   |
| ------------------------------- | ------------------------------------------------------------------ | ---------------------------------------------------------- |
| CMS                             | 作品、配方、公共输入素材、来源、复用声明、发布版本和排序           | 内容不完整阻止相应发布；不调用生成，不保存瞬时余额和可用性 |
| Client 的 models／model-content | 解码公开合同、媒体关联和作品身份；供模型详情、目录预览和创作页使用 | 合同不匹配明确失败，不猜字段、不补本地示例                 |
| Client 的 creation              | 当前模型选择、作品流、深链和创作入口                               | CMS 错误与正常空列表分开，不逐模型请求整个目录的详情       |
| Client 的 playground            | 配方适配、素材准备、草稿、撤销、任务快照、执行和恢复               | 原子应用草稿，取消过期准备任务；沿用既有执行链             |
| Client 的 auth／billing         | 身份、登录返回、充值和订单能力                                     | 提供有限的创作继续入口，不直接提交生成                     |
| Core／网关                      | 当前能力、价格、身份、引用上传、任务、幂等、结果和真实计费         | 服务端重新校验实际输入；结果未知时恢复原意图               |

这些是现有系统内的模块职责，不新增部署服务、数据库到客户端的直连或第二套生成器。

必须保持：

1. 预览、做同款、登录、充值完成和草稿恢复都不自动创建生成请求。
2. 仅显式新生成创建新 intent；原任务查询、重试观察和凭证刷新不得创建替代任务。
3. 下一稿、已提交任务、CMS 作品是三个独立状态，不能彼此覆盖。
4. 输出素材和参考输入分开关联，不能将成品自动当原始输入。
5. CMS 允许复用与当前可执行是两个判断；客户端显示可用也不能替代 Core 最终校验。
6. 价格、扣费与退款依据 Core；未知证据保持未知，预估不能显示为实际消费。
7. 私人提示词、文件、订单、令牌及授权证据不进入公共作品、URL、分析事件或普通日志。

## 3. CMS content model

### 3.1 存储与版本边界

继续使用 `models.showcase[]`，维持每模型最多 100 行。作品归属于所在模型，不重复保存另一份可独立修改的执行模型 ID。沿用 CMS 原生文档、草稿、revision、发布 `versionId` 和发布历史；不增加重复的作品发布状态机。

作品 `id` 使用 CMS 行 UUID，作为身份和关联依据；`key` 是模型内唯一的非本地化编辑标识。修改标题、数组顺序、使用类型和配方不更换 ID。复制作品产生新 ID；删除后不得把同一 ID 分配给另一件作品。数组顺序即展示顺序，不再增加平行的排序字段。

一次发布仍是整个模型、全部选定语言的原子发布。showcase 不能独立于模型定时发布。作品持续运营若未来确实受此限制，再评估独立集合；本次不预建第二套存储。

### 3.2 公共字段

以下为新模型定义，取代旧 showcase 的顶层 `prompt`／`settings`。原始输出的 `media`／`poster` 路径保持，避免无必要地重绑成品媒体。

| 字段             | 类型与发布约束                                                           | 本地化             |
| ---------------- | ------------------------------------------------------------------------ | ------------------ |
| `id`             | 原生 UUID，稳定且不允许重复                                              | 否                 |
| `key`            | 1–80 字符，沿用 slug 校验，模型内唯一                                    | 否                 |
| `title`          | 非空，最多 256 字符                                                      | 是                 |
| `description`    | 最多 2000 字符                                                           | 是                 |
| `mediaType`      | `image`／`video`／`audio`／`text`／`none`                                | 否                 |
| `media`          | CMS media 关联；图片、视频、音频必填且 MIME 匹配；文本和 none 为 null    | 否                 |
| `poster`         | 可选图片关联；新发布的视频作品必须配置封面                               | 否                 |
| `alt`            | 最多 512 字符，视觉作品非空                                              | 是                 |
| `outputText`     | 文本作品非空，最多 100000 字符；其余允许 null                            | 是                 |
| `provenance`     | 保留 `kind`、`sourceLabel`、`sourceUrl`、`createdAt`；来源不代表复用许可 | 来源说明是，其余否 |
| `usage`          | `preview`／`remix`，默认 `preview`                                       | 否                 |
| `previewContext` | 仅 preview 可有，保存只读的历史提示词和参数说明，不可执行                | 是                 |
| `recipe`         | 仅 remix 必须有，使用下述判别结构；preview 必须为 null                   | 否                 |

`usage=remix` 首版只接受 image／video。audio／text／none 保留展示语义且必须为 preview。`previewContext` 与 `recipe` 互斥，避免两份提示词和参数漂移。文档中的参数预设仍由 `parameterReference` 管理，不把 none 类型作品自动当配方。

`previewContext={prompt,settings}` 沿用旧展示文本和有界 JSON，既不能触发输入下载，也不能成为生成请求。将旧资料迁为 preview 不丢失可阅读内容。

### 3.3 配方结构

```ts
type ShowcaseRecipe = {
  operation: 'image.generate' | 'image.edit' | 'video.text-to-video' | 'video.image-to-video';
  prompt: string;
  settings: ImageSettings | VideoSettings;
  references: {
    id: string;
    role: 'reference' | 'first_frame' | 'last_frame';
    media: MediaRelation;
  }[];
};
```

这是结构示意；实现必须按 `operation` 使用严格的四分支判别 schema，而非允许任意 operation 与任意 settings 组合。

| 模式                   | settings                                                                                      | references                                                             |
| ---------------------- | --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `image.generate`       | `resolution`、`aspectRatio`                                                                   | 必须为空                                                               |
| `image.edit`           | `resolution`、`aspectRatio`                                                                   | 一至模型上限张 reference，数组顺序是输入顺序                           |
| `video.text-to-video`  | `resolution`、`durationSeconds`、`aspectRatio`；模型开放时包括 `cameraFixed`、`generateAudio` | 必须为空                                                               |
| `video.image-to-video` | `resolution`、`durationSeconds`；模型开放时包括 `generateAudio`                               | 恰好一张 first_frame；可选一张受支持的 last_frame；禁止 reference 角色 |

不发送图生视频模式不支持的比例或固定镜头字段。不开放 seed、负面提示词、批量数或任意供应商扩展参数。CMS 配方只使用上述规范字段名；旧别名只在一次性数据迁移中处理，不保留两套公开字段。

提示词保留实际执行原文，不随界面语言自动翻译。图片和文生视频要求非空；图生视频可为空，但必须满足该模型 Core 的最小长度。trim 仅用于检查必填文本是否为空，提交不裁剪用户原文；同步调整当前 submitGeneration 在提交前 trim 的行为。结构预算采用至多 20000 Unicode 码点并受当前模型更小上限约束。实现必须统一 DOM 计数、前端校验和 BFF 长度口径，不沿用 UTF-16 与 Unicode 混用的差异。

结构预算：resolution 非空且最多 12 字符；durationSeconds 是 1–120 的整数；布尔值保持 boolean，false 是有效值。比例语法沿用执行合同。图片／视频实际可选值及组合由同一 Core 能力适配验证；不因通过结构校验就宣称能生成。

“完整”指模式所需输入均已明确。对于可切换的声音、镜头等字段，配方显式记录选择；模型未开放的字段必须缺席。当前执行适配要求非空 resolution，本次遵循这一合同，不发明空档或默认档。不能被当前四模式执行合同表达的模型只提供预览，后续有明确 Core 契约后再扩展。

### 3.4 输入素材与媒体元数据

输入素材采用原生 upload 关联，不能填任意 URL、Core 私有历史 ID、临时供应商地址或服务器文件路径。每个 reference 行有稳定 UUID；顺序由数组表达，不重复保存 index。允许原始 PNG／JPEG／WebP；应用时通过既有图片准备流程验证并在需要时转换为 PNG。单个原始及处理后文件均不超过 8 MiB、最大边长 8192、最大像素数 16777216；模型更严格时取更小限制。总数仍受现有执行 schema 的 16 项预算和模型上限约束。

原成品绑定路径保留 `showcase.<作品id>.media`、`.poster`。新增参考素材路径为 `showcase.<作品id>.recipe.references.<引用id>.media`。CMS 的稳定行路径遍历、公开媒体授权和预览媒体读取都必须覆盖这些嵌套关联。

PublicMedia 沿用 bindingId、mediaDocumentId、url、urlExpiresAt、mimeType、bytes、digest、width、height、alt。CDN 签名 URL 是交付地址，不是内容身份。首次实现不要求新增视频转码／探测流水线：已知宽高直接布局；视频宽高为空时先用加载占位，读取真实 metadata 后按原比例显示。视频真实时长来自播放器 metadata；配方 durationSeconds 只能标为生成配置时长，不能当演示片段真实长度。

### 3.5 私有复用确认与试跑记录

新增编辑字段不等于授权已经存在。CMS 需保存只对管理端可读的 `reuseReview` 与 `verification`，公开投影明确排除内部证据、审核人、任务标识和联系方式。

| 记录           | 字段与规则                                                                                                                                                                                                |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `reuseReview`  | `status=unreviewed/allowed/prohibited`、公开 `notice`、私有 `basis=owned/licensed/permission`、`evidenceRef`、`confirmedBy`、`confirmedAt`、`rightsFingerprint`；确认涵盖输出展示及全部输入公开分发和复用 |
| `verification` | `status=unverified/passed/failed`、`inputFingerprint`、`outputFingerprint`、`verifiedAt`、`verifiedBy`、私有 `evidenceRef`；记录该精确配方与当前展示成品相符的真实成功试跑                                |

审核人和时间由 CMS 根据当前管理身份写入，不接受编辑器伪造。`evidenceRef` 是受权限保护的工单或资料引用，不能放入自动公开绑定的 upload 字段。审核是有证据的人工声明，CMS 不凭一个任务 ID 自动证明外部生成成功。

摘要只在 CMS 服务端生成。规范化过程为：拒绝未知字段、undefined和非有限数 → 对每层对象键按 JavaScript 字符串默认升序排列 → 保留数组顺序和字符串原始Unicode序列 → JSON.stringify无缩进序列化 → UTF-8字节 → SHA-256小写十六进制。布尔false、空数组、可合法为空的prompt保留；不插入隐藏默认值，也不做字符串Unicode规范化。金额和短期URL不参与计算。

`inputFingerprint` 的精确输入为 `{modelId,operation,prompt,settings,references}`，references依次为 `{role,mediaDocumentId,digest,mimeType}`；原生引用行ID和bindingId不参与摘要。公开 `recipeHash` 必须等于这个 inputFingerprint，不另定义摘要算法。客户端和BFF从同一公开版本读取它，不按下载URL、转换后的PNG或用户修改稿重算来源hash。客户端媒体解码需保留用于源配方验证的原始身份、digest和mimeType；不能像现有简化投影一样只保留URL与尺寸。

`outputFingerprint` 对 `{mediaType,media,poster,outputText}` 做相同规范化；media／poster为null或 `{mediaDocumentId,digest,mimeType}`。成品变化必须重新确认配方与展示结果相符。原始输入素材更换、配方改变或模型执行ID变化使旧试跑确认失效；展示标题或作品顺序变化不要求重新试跑。

`rightsFingerprint` 对 `{outputFingerprint,prompt,references}` 做同一规范化；references采用上述有序素材身份。它独立覆盖成品、封面和所有输入素材，以及实际配方提示词；更换其中任一素材或提示词必须重新确认复用范围，不能沿用旧成品的许可。发布分别检查 rightsFingerprint、inputFingerprint 和 outputFingerprint，不把一套校验代替另一套。任何hash只能证明内容对应，不能单凭hash证明权利或试跑真实发生。

发布 remix 必须同时满足结构完整、复用确认有效、试跑通过且指纹对应当前配方。发布动作本身不调用付费生成。preview 的不完整草稿允许保存；选择 remix 后尚未补齐也允许保存草稿，但发布明确报字段级错误，不自动发布或悄悄降级。

### 3.6 类型修改与公开状态

| 操作            | 草稿行为                                                                                     | 公开结果                                                   |
| --------------- | -------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| preview → remix | 保留 ID；建立 recipe；只读展示可辅助人工录入，但不自动猜 operation／输入素材；完成确认与验证 | 发布前仍是旧 preview，成功发布后出现做同款                 |
| remix 修改配方  | 保留 ID；指纹相关确认失效；允许继续编辑                                                      | 原已发布版本继续服务；新版本通过全部校验再替换             |
| remix → preview | 清除可执行 recipe 和有效复用标志；可把文本转成只读 previewContext                            | 发布后移除做同款；已经提交的任务按快照继续                 |
| 删除／撤回作品  | 使用原生模型编辑／撤回能力                                                                   | 最新内容中消失，新应用返回不存在；不自动删除 Core 私有结果 |

类型往返时旧配方可从受限 CMS 历史找回，但不会在 preview 公开 DTO 或隐形可执行字段中留存。发布后的 CDN 旧签名在有效期内可能继续可读；撤回不是对已公开字节的远程回收。

## 4. 接口契约

本节定义本地隔离版本的新字段、错误码和接口；生产环境尚未切换。CMS 公开 HTTP 路径保留，showcase 是破坏性变更，公开 envelope 从 `oneaster-public.v1` 升为 `oneaster-public.v2`；CMS 仍生成带实际 v2 元数据的合同；依据用户在 Client 聊天的后续明确要求，Client 不将版本号等值作为读取门禁，保留实际上游 contractVersion，并以必需字段、结构、语言、媒体绑定和摘要校验判断可读性。相同规则覆盖普通 JSON、聚合及导出流；兼容的新版本号不需要改 Client，旧 showcase 结构仍应因不符合新 schema 被拒绝，不双读旧新字段。模型原生 schema 采用 5，保留历史 schema4 的身份与迁移；正式切换时须核对上游版本未冲突，不覆盖已有迁移。

### 4.1 CMS 公开读取与管理操作

| 现有入口                                                | 目标行为                                                                                                                                          |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/public/models/:slug?locale=...`                | 仍返回完整模型、showcase 和 media map；model.versionId 标识本次作品所属公开版本；已发布作品解码失败必须使读取明确失败，不能静默丢行后伪装完整列表 |
| `GET /v1/public/models`                                 | 仍只返回目录卡片；不把完整配方复制到列表，不扫描全部详情来构建当前作品流                                                                          |
| `GET /v1/public/media/:bindingId`                       | 原公开媒体鉴权、GET／HEAD／Range；新增 reference 绑定按同一发布资格授权                                                                           |
| 原生模型管理 create／update／validate／publish／history | 扩展生成 schema、编辑表单、字段错误和乐观 revision 校验；复用现有操作，不新建平行作品管理 API                                                     |

管理 API 的真实路径与入参由 CMS 已注册操作和生成 OpenAPI 决定；不在 client 文档臆造硬编码管理路径。每种语言的公开展示与同一非本地化 recipe 一致；不得让翻译发布改变执行原文。

公开 remix 项示意：

```json
{
  "id": "00000000-0000-4000-8000-000000000001",
  "key": "product-motion",
  "title": "商品镜头运动",
  "description": "替换首帧后创作自己的镜头。",
  "mediaType": "video",
  "media": "00000000-0000-4000-8000-000000000002",
  "poster": "00000000-0000-4000-8000-000000000003",
  "alt": "围绕商品缓慢移动的镜头",
  "outputText": null,
  "provenance": {
    "kind": "model-output",
    "sourceLabel": "OneAster",
    "sourceUrl": null,
    "createdAt": null
  },
  "usage": "remix",
  "previewContext": null,
  "recipe": {
    "operation": "video.image-to-video",
    "prompt": "A slow camera move around the product",
    "settings": { "resolution": "720p", "durationSeconds": 5 },
    "references": [
      {
        "id": "00000000-0000-4000-8000-000000000004",
        "role": "first_frame",
        "media": "00000000-0000-4000-8000-000000000005"
      }
    ]
  },
  "recipeHash": "<服务端生成的64位小写十六进制摘要>",
  "reuseNotice": "参考素材允许用于同款创作。"
}
```

此示意不声称任何具体线上模型支持该分辨率和时长。media 的值为 bindingId，完整 URL、MIME、大小、摘要和尺寸位于同一模型的 media map。preview 项必须 `recipe=null`、`recipeHash=null`，可有 previewContext，不能根据非空文本推断可执行。

### 4.2 做同款清单 BFF

新增 `GET /api/creation/showcase`，为包括无参考图的文生配方提供统一的版本与能力重查入口。必填query为 `locale`、`modelSlug`、`versionId`、`showcaseId`；校验规则与下述素材入口一致。读取当前CMS公开模型，核对版本并定位作品，然后复用现有model-projection读取Core公开能力和rates。

200返回 `{modelDocumentId,modelVersionId,modelId,showcase,media,capabilities,rates,availability}`。showcase采用4.1的单条公开DTO，媒体字段仍为bindingId；新增media为 `Record<bindingId,PublicMedia>`，从同一CMS版本的media map构建，覆盖成品、封面和全部references，不能在相同bindingId下出现冲突元数据。清单客户端通过bindingId查表，不能把媒体字段有时解析为字符串、有时解析为对象。原CMS模型详情的media map仍按sourcePath组织，只有此BFF清单采用bindingId索引，两者都不形成额外持久化副本。

capabilities和rates沿用现有VisualCapabilities／PlaygroundRate结构，来源为Core。availability为 `{state,reason}`，state限定preview-only／ready／unavailable，reason限定null／previewOnly／capabilityUnavailable／unsupportedRecipe。CMS正确而Core不可达时仍200返回作品、null能力、空rates及unavailable，不伪装没有作品或价格为0。

不需要登录，不返回用户余额、私有能力、凭证或审核资料；总期限15秒，响应预算256KiB，Cache-Control:no-store，重用下表400／404／409／429／503／504错误。Core不可用是上述200业务状态；CMS内容本身不可读才是503。页面渲染的checking是此只读请求进行中的客户端状态。

用户点击做同款后先取得该清单；只有ready才准备素材。成功应用时用同一清单更新表单的公开能力和估价投影，再填入其完整配方，不能用新配方搭配旧参数枚举。版本改变返回409，用户刷新预览后重新选择，清单读取绝不提交生成或触发试跑。

清单JSON经语言根布局的公共QueryClient按模型、版本、作品及配方摘要合并在途读取，每次显式准备仍读取最新清单。schema、身份、配方摘要及公开媒体URL验证成功后才进入零新鲜度/零GC缓存；凭据URL、blob/data地址与fragment拒绝。JSON期限15秒、整体素材准备30秒，逐调用方可取消；其他消费者仍需读取时不互相取消。File、Blob、objectURL和解码资源保留在可取消准备流程，不进入Query。

### 4.3 公开参考素材 BFF

新增 `GET /api/creation/showcase-reference`，用于避免浏览器跨域下载限制，同时不接受任意下载地址。

输入仅允许 `locale`、`modelSlug`、`versionId`、`showcaseId`、`referenceId`，每键恰好一个值；未知字段拒绝。locale 使用已启用语言，slug 复用现有校验，其余为 UUID。该入口无需用户登录，只能读取已公开且 usage=remix 的作品输入；不接受 preview grant、Core task ID、URL 或请求体。

执行顺序：读取最新公开模型 → 核对 versionId → 定位作品和 reference → 检查有效复用声明 → 从已配置 CMS origin 的 `/v1/public/media/<bindingId>` 获取字节 → 校验 MIME、大小和摘要 → 返回图片。所有操作只读，不上传到 Core。忽略来路账户 cookie，出站不携带登录 Bearer，不跟随重定向，不把客户端 URL 交给 fetch。

成功为 200 图片 bytes，显式 Content-Type、Content-Length、X-Content-Type-Options:nosniff、Cache-Control:no-store。单次上限 8 MiB、总期限 15 秒；调用方取消向全部下游传播，并取消未读 body。前端一次配方准备总期限 30 秒、最多两个并行下载，不对失败无限自动重试。

| 状态     | 新错误码                   | 含义与下一步                                    |
| -------- | -------------------------- | ----------------------------------------------- |
| 400      | `invalidShowcaseQuery`     | 输入不合法，纠正请求                            |
| 404      | `showcaseNotFound`         | 模型／作品／reference 不存在或已撤回            |
| 409      | `showcaseChanged`          | 公开 versionId 已变化，刷新预览后由用户重新应用 |
| 422      | `showcasePreviewOnly`      | 仅预览或复用声明已失效，不允许读取配方输入      |
| 429      | `showcaseLimited`          | 按 Retry-After 手动重试                         |
| 502      | `showcaseReferenceInvalid` | 上游内容、MIME、摘要或尺寸不符                  |
| 503／504 | `showcaseUnavailable`      | CMS／存储不可用或准备超时，原草稿不变           |

错误 JSON 为 `{"error":{"code":"showcaseChanged"}}`，不输出内部 URL、授权资料或原始异常。普通素材失败不刷新用户认证、不创建新生成 intent。使用既有入口限流能力；具体容量参数在上线负载验证中确定，不声称无限匿名下载能力。

### 4.4 生成与恢复接口

继续使用 `/api/playground`、`/references`、`/capabilities` 及既有 Core `/pg`、引用上传路径。生成字段仍为 locale、modelSlug、expectedModelId、operation、prompt、settings、references，以及现有 nativeBody；真正发起生成时重新验证当前发布资格、能力、文件凭证、身份和输入，不信任 UI 状态。

CMS 公共 binding 不直接作为 Core reference；先在浏览器得到受检 File，再在显式 Generate 中沿用当前 `/api/playground/references` 上传和签名凭证流程。任何源码 URL、CMS 管理资料和公开配方 JSON 都不能直接透传供应商。

费用未知时显示无法预估，继续采用既有是否允许生成的业务规则；不能以未知显示 0 或承诺免费。402 后保留草稿并提供充值入口。实际价格与预估发生变化时显示当前报价，等待用户明确提交；CMS 不冻结成交价。

停止观察只中断读取。视频恢复优先经保留 intent／request 查询原任务并取得新 receipt，不能永久复用过期 proof。权限拒绝和凭证过期不可一律通过重新生成处理。原意图恢复不因 CMS 后来修改、撤回作品而失去读取本人已受理任务的资格。

### 4.5 来源归因合同与能力边界

当前请求和消费合同没有作品来源字段；日志能关联 request_id，但不能由时间相近推算是哪件作品带来的消费。完整商业归因需要 Core 配套，不能只靠前端埋点宣称完成。

目标是在 BFF 生成 envelope 增加可选 `creationSource={modelDocumentId,modelVersionId,showcaseId,recipeHash,applyId,modified}`；UUID、64 位哈希、boolean 严格校验。来源由客户端应用配方时冻结；再次手动编辑保留来源并标记 modified，应用另一作品更换来源，撤销恢复上一来源。新 source 不进入 nativeBody，不参与价格／权限判断。

BFF 初次提交核对来源是否为已公开作品，成功时通过新增受限 header `X-OneAster-Creation-Source` 向 Core `/pg` 传递该 JSON 的 base64url 表示；上限 1024 bytes。旧版本或失效的分析来源可标为未验证并忽略，不得单独阻止用户用合法自定义输入生成。Core 将 source 与首个成功认领的 owner+intent 一同持久化在既有 OneAsterPlaygroundIntent 的可空 JSON 字段中，重放不得改写来源，恢复只读。生成的 payload 幂等指纹不包含分析标签，标签失败不触发第二次计费请求。

该 header 和持久化字段由本地 Core 配套实现，生产网关尚未切换；未完成配套切换时不得假定 headers 会被保存。Core 读回原请求时可选返回 `creation_source`；BFF 仅对当前 owner 解码，不向公共作品暴露用户数据。客户端提供的行为来源是分析信号，不能作为会计、返佣或授权证据。

浏览器分析事件目标形状为 `{eventId,event,occurredAt,modelDocumentId,modelVersionId,showcaseId,recipeHash,applyId,intentId?,requestId?}`；事件只包含公开标识和关联元数据。event 限定 artwork_impression、artwork_preview、recipe_applied、generation_submitted、generation_result、result_downloaded。曝光按实际进入视口计算；重复 eventId 去重，提交和生成按 owner+intent 去重，结果下载不是用户满意度证明。

当前没有查到通用事件接收／存储平台，因此本次不指定虚构可用的埋点 HTTP，不新增分析服务。实现阶段先完成标准事件适配接口及 Core 来源关联；接收端未接好时按观测缺失报告，失败不阻止生成。匿名曝光到付费的跨会话全量漏斗、实验分组和财务归因必须另有真实数据接收与受权报表支撑，不能列为仅完成瀑布流后的已交付效果。

## 5. 运行时资格和业务流程

### 5.1 可做同款的派生状态

CMS `usage` 表达运营意图，运行时采用 `preview-only`／`checking`／`ready`／`unavailable`。ready 同时满足：remix 内容有效、当前模型和 operation 匹配、全部必要参数支持、参考素材可准备、必要补充能力可确认。Core 暂不可达为 unavailable，不把 CMS 内容改回 preview，也不持久化“永久不可用”。

当前尾帧补充查询只在登录后执行。目标选择统一公开catalog投影，不另建匿名会话或第三个能力端点：Core现有 `GET /oneaster/v1/model-catalog/detail?model=...` 的data新增 `media_capabilities={supports_last_frame:boolean|null}`。这是新字段，不声称当前已有。值由Core依据真实已启用执行适配生成；null明确表示尚不能确认，不能按模型名字或参数关键词猜支持。

Client的目录decoder、VisualCapabilities投影、清单接口和执行前校验都读取这一个字段，再与publication及图生能力取交集。删除尾帧对登录后`/pg/capabilities`补充查询的独立依赖，其他私有／音频能力不因此公开。未确认前含尾帧作品保持checking／unavailable；首帧配方不受这项未知能力阻塞。Core字段未就绪时可以交付无尾帧的四模式首批内容，但不能宣称尾帧配方已通过匿名完整复用验收。

CMS 发布只做静态合法性和审核检查，不同步依赖 Core 当前在线状态；前端应用与 Core 执行分别做动态校验。新模型能力未知只允许预览，有明确重查入口；不自动替换模型、丢字段、换分辨率或借用当前草稿参数。

### 5.2 预览与应用

点击作品打开共享 Base UI 预览，展示完整原比例媒体、标题、来源、提示词和参数；只有 remix 项能看到配方动作。ready 卡片独立提供“做同款”，无需先打开弹窗；按钮与预览触发器分离，不嵌套 button。preview 项只显示预览操作。

应用按以下顺序进行：捕获当前草稿和撤销点 → 验证当前版本与能力 → 下载全部原始参考素材 → 图片解码与限制检查 → 按 operation 构造完整下一稿 → 一次提交到当前 workspace → 定位提示词并显示成功和撤销。

准备阶段不修改左侧，不让用户误以为已成功。任一环节失败保留原草稿。新的应用、手动编辑、切换模型、撤销或卸载取消旧准备任务；用草稿 generation 标识拒绝晚到结果。preview 弹窗关闭取消它发起且尚未完成的准备。blob URL 归创建方释放。

应用时设置明确模式，替换该模式全部参数、引用及顺序，清除上一模式无关输入。撤销恢复完整快照，包括此前的未选择状态和归因。生成进行中仍可编辑下一稿，但同 workspace 未决任务继续禁止新生成和模型切换。

### 5.3 登录、充值与草稿继续

目标是在共享 `[locale]` 布局内、认证身份重建边界之外放置 playground 所有的实例化创作继续 Provider，仅用于显式登录／充值往返的一份待续草稿。沿用 AuthProvider 和 Console account 判定，不创建跨请求用户单例。

内存 handoff 内容包括版本、随机 UUID、locale、模型身份、operation、prompt、settings、有序 Files、来源和创建时间。文件对象共享不可变引用，不复制 bytes。未决执行状态、Bearer 和 payment intent 不放入该草稿。草稿继续有效期为发起 handoff 后 30 分钟，是初始资源保留策略，不是支付完成时限；到期只释放内存并提示，不取消订单或任务。

登录由已有 `/login?next=...` 返回同标签页；扩展 create 查询白名单接受 `continuation=<uuid>` 和可选 `showcase=<uuid>`，其余原规则不变。continuation 只能匹配本标签内存记录，不能凭 URL 读取服务器草稿。匿名草稿只有用户发起的登录 handoff 可绑定到首次成功登录的账号；记录同时受目标、nonce、认证来源和期限限制。退出、已登录账户互换和 issuer 改变清理记录，不能把 A 的草稿自动交给 B。

充值链接携带上述公开定位和 continuation，billing 只提供经白名单校验的“返回创作”入口；不把任意 URL 注入支付渠道 return URL。继续沿用现有 Stripe 固定 success/cancel URL 与订单核验。返回原窗口时刷新钱包；余额足够也不自动提交。单独从控制台打开充值不创建创作 handoff。

同标签 SPA 登录／充值往返应恢复完整未提交稿；新标签页、硬刷新、关闭浏览器或超时不能承诺恢复私人 prompt／文件。URL 可定位公开作品并重新打开预览，由用户再次应用；提示原私有草稿不可恢复，不伪造“已恢复完整输入”。不把私人输入写入 sessionStorage、localStorage、history.state 或支付 URL；现有仅请求元数据恢复保持独立。

### 5.4 瀑布流与无障碍

桌面右侧按可用宽度形成 2–4 列，卡片目标宽度约 240–320px；窄屏根据实际宽度为 1–2 列，不为固定两列压缩操作区。以媒体自然比例形成不同卡高，标题最多两行，不强制 4:3 裁切。准备、错误、预览与仅预览标记始终可读，不依赖颜色区分。

DOM 顺序保持 CMS 顺序；瀑布流采用不 dense 重排的网格行跨度方案，测量和媒体加载更新只调整高度，不将后项填入前方孔洞。键盘遍历顺序与视觉行顺序一致，保留 list／listitem 语义；未初始化时以普通网格显示。ResizeObserver 等测量均有释放。第一版最多 100 项，不引入虚拟列表或无后端游标的假无限滚动；可以分批挂载已取得项并明确这是本地展示，不伪装服务器分页。

视频默认封面且preload=none，未进入可见范围不加载视频源，图片和封面按可见范围懒加载，避免一次请求全部成品。悬停／键盘聚焦时可静音预览；减少动态效果偏好不自动播放。同一 gallery 只播放一个，离开、滚出视口、页面隐藏、打开预览和卸载时暂停，捕获 play 拒绝并释放监听。移动端点击进入可控预览，做同款按钮一直可见。媒体失败仍保留文字和可达操作，不能显示伪造作品；没有真实时长时不展示伪造时长。

预览支持 Esc、焦点约束、关闭回到对应卡片；应用后焦点转左侧提示词。移动端应用后定位配置，提交后定位任务，不能让结果完全位于首屏下方而没有提示。所有文字走 CMS 发布消息，RTL 使用逻辑方向并保持数字比例可读。

## 6. 迁移与发布方案

### 6.1 受影响消费者

| 范围                                                          | 迁移要求                                                                                     |
| ------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| CMS collections／presentation／validation／migration          | schema 5、判别表单、关联校验、私有审核字段、历史转换                                         |
| CMS site 公共 schema／projectShowcase／媒体授权／生成 OpenAPI | v2 DTO、reference 绑定展开、禁止漏出证据；生成合同与解析失败策略同变                         |
| Client contracts.generated、content transport、messages       | 上游 envelope 版本元数据保留、生成类型和消息键核对；运行时不写死版本；不手改生成合同冒充完成 |
| Client models／model-content                                  | 新作品类型与现有 documentation example 区分；移除旧 showcase 顶层 prompt/settings 读取       |
| 模型详情／资料／目录媒体／首页目录选材                        | 同一新输出素材读取；仅展示适配，不调整首页布局、响应式或动画                                 |
| creation／playground                                          | 瀑布流、资格、素材准备、完整 apply／undo、继续 Provider、任务恢复                            |
| auth／billing                                                 | 有界 handoff、返回白名单、返回入口、身份清理；不改支付扣费规则                               |
| Core                                                          | 公开模型尾帧能力字段、可选来源持久化及原请求读回；不改生成原生 body 或收费幂等语义           |

当前 CMS `ModelExample` 同时被资料示例和 showcase 消费。目标将有发布身份的作品定义为明确类型；资料参数预设保留独立契约。需要在资料中展示作品时由单一展示投影读取 recipe 或 previewContext，不保留旧 HTTP 形状作为兼容别名。

### 6.2 旧数据转换

1. 对全部保存／发布／历史 revision 执行可重复的 schema 转换，不只更新最新草稿；保留原生 document、version、行 ID、顺序、语言、发布指针和媒体来源。
2. 旧作品统一 `usage=preview`、`recipe=null`、有效复用与试跑状态未确认；原 prompt/settings 原样进入本语言 previewContext，不能丢数据或自动提权为 remix。
3. 保留原 media/poster 稳定路径，禁止全量复制成品；不从图片比例、来源标签或旧参数猜 operation、参考角色及授权。
4. 顶层旧 prompt/settings 仅在迁移转换器读取；运行时只消费新结构。已有 documentation 场景和参数预设不移动。
5. 跨语言 recipe 不自动选英文或拼接；全部旧内容先保留 previewContext，运营统一录入非本地化原始配方。缺封面／alt 的旧记录先保留原发布内容可读，下一次新发布需补齐目标规则，迁移不伪造元数据。
6. 转换满足对已经迁为目标结构再次运行不改变身份和内容；异常记录隔离报错，不能通过丢弃作品让迁移成功。

### 6.3 分阶段实施与切换

| 阶段             | 交付与进入下一阶段的条件                                                                                                   |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------- |
| A 合同与隔离装置 | 锁定 CMS schema／公开 v2／BFF DTO／消息；四模式真实结构的 fixtures 与反例；盘点全部消费者                                  |
| B CMS            | 迁移、原生媒体关联、编辑 preview↔remix、发布校验、私有证据隔离；在隔离数据库证明历史及发布指针保留                         |
| C Client         | 新解码、瀑布流、准备与 apply／undo、模式切换、登录充值继续、失败恢复；原详情和首页视觉回归                                 |
| D 内容           | 内容运营交付首批四模式授权和成功试跑证据；未齐全模型保持仅预览                                                             |
| E 配套发布       | 备份 CMS 数据及媒体绑定，准备 CMS／Client 成对镜像；受控窗口停止内容写入与旧版本流量，先迁移、再成对切换并清理旧进程和缓存 |
| F 商业观测       | Core 来源关联联调；事件接收端和报表有真实证据后再宣称完整转化测量                                                          |

零兼容窗口不等于先单独上线破坏性 CMS 字段。E 阶段需要受控维护／流量切换，旧客户端不能继续命中新 v2。所有 CMS 公共 envelope 的结构校验、CLI／SDK／管理预览等消费者均需盘点，不能只测试 create 页面；Client 不得因上游兼容版本标签变化误拒整个站点。

schema 准备、回填、激活沿用 CMS 已有迁移器和真实命令入口；命令在实施前再次从当前 package.json／CLI 解析器核对。本文不执行 DDL、publish 或 deploy。

回退必须成对恢复 CMS／Client 版本及兼容数据。恢复备份只适用于新写入尚未开放；若已经产生新配方、审核或内容写入，不直接覆盖备份丢弃新数据，应暂停内容写入并前向修复或先导出新增版本。Core 已发起的收费任务和原意图不得因内容回退删除，恢复入口继续可用。

## 7. 商业衡量与内容运营

主目标指标为进入创作页的新用户首次成功生成率和首次实际消费转化率；成功依据可用生成结果，消费依据 Core 有结算证据的实际金额。后续观察再次生成、下载及重复消费，不把下载等同满意度，不把充值等同作品消费。

建议分别报告：作品曝光到预览、预览到配方应用成功、应用到提交、提交到成功、成功到下载、首次实际消费与后续消费。匿名与登录、直接生成与模板来源、四种模式分别分组。试验若只比较自选同款用户与直接生成用户，会有自选择偏差；没有可比较分组不能声称因果提升。

成本包括上游调用、媒体传输／准备和内容制作维护。预估金额不作为营收，未知 charge 不当零。没有上游成本数据时只报告实际消费，不能报告贡献利润。没有服务端来源和可靠接收端时只报告观测到的交互样本，不能报告完整财务归因。

内容运营负责人维护四模式首批供给、授权确认和失效配方处理；工程负责人维护能力适配和错误诊断；商业分析负责人对接事件接收和 Core 账单证据。具体人员由项目分工指定；本调查不捏造已承诺的负责人或试跑结果。

## 8. 验收标准

以下是实现和上线所需的验收标准；实际通过证据、失败和未执行项见 showcase-execution.md，不由本表自动声明通过。

| 编号 | 场景                                        | 必须观察到的结果                                                         | 证据入口                 |
| ---- | ------------------------------------------- | ------------------------------------------------------------------------ | ------------------------ |
| CM1  | preview 有媒体但无 prompt/settings          | 可预览，无做同款，原草稿不被清空                                         | CMS 合同＋组件／浏览器   |
| CM2  | preview 补齐四种任一配方并改 remix          | 草稿保存成功，发布前线上仍旧 preview，发布后同 ID 可复用                 | CMS 真实数据库＋公开读取 |
| CM3  | remix 缺参数／参考／有效审核／试跑          | 发布字段级失败，不调用生成、不悄悄降级                                   | CMS validator／publish   |
| CM4  | remix 改 preview、删除或撤回                | 新入口不能应用，已提交本人任务可继续恢复                                 | 跨服务旅程               |
| CM5  | 修改输入或模型执行 ID                       | 审核／验证指纹失效；改展示标题不误清配方                                 | CMS 集成                 |
| CM6  | 管理证据含内部任务或附件引用                | 公共 DTO／媒体绑定／预览均不泄露                                         | 投影和权限测试           |
| CT1  | 四模式完整配方应用                          | 模式、prompt、全部参数、输入角色与顺序正确；零生成 POST                  | 组件＋E2E                |
| CT2  | 图生配方应用到已有文生或其他图生草稿        | 无旧字段／旧引用残留；撤销恢复完整原稿                                   | 组件                     |
| CT3  | 多 reference 中一个失败、摘要不符或图片超限 | 全部停止，原稿和撤销状态保持；无上传与扣费                               | BFF＋组件                |
| CT4  | 连续应用、手动编辑、关闭预览、卸载          | 晚到下载不能覆盖；请求、URL、监听均释放                                  | 生命周期测试             |
| CT5  | 文生或图生作品在预览和应用间发布版本变化    | 清单或素材入口409，刷新再由用户应用，不混用版本媒体；无参考图也必须重查  | BFF＋CMS 旅程            |
| CT6  | Core 故障或能力／参数组合变更               | 可浏览作品，动作解释不可用；不默认换档或发字段子集                       | adapter＋故障注入        |
| CT7  | 未登录使用含尾帧的配方                      | 通过公开能力判断或明确未确认；不读取用户私有能力                         | API＋匿名旅程            |
| UX1  | 单作品、混合宽高比和最多100项               | 原比例、无复制、无横向溢出、顺序与键盘一致                               | 浏览器几何与截图         |
| UX2  | 桌面、390px手机、低高窗口与RTL              | 操作可达；应用定位配置，提交定位任务；固定生成区完整                     | 定向布局E2E              |
| UX3  | 预览、Esc、应用与撤销                       | 焦点约束和恢复正确，无嵌套交互元素                                       | 键盘E2E                  |
| UX4  | 多视频、页面隐藏和减少动画                  | 最多一个静音预览；按规则暂停和清理                                       | 浏览器媒体事件           |
| AU1  | 匿名改稿后同标签登录／注册／取消／返回      | 合法 handoff 恢复，取消不生成，重复返回不重复应用                        | 认证E2E                  |
| AU2  | 充值／取消／未到账／钱包读取失败            | 原稿保留，余额用真实读取，绝不自动生成                                   | billing E2E              |
| AU3  | A退出、B登录、issuer变化、handoff过期       | 无跨账户输入泄露，资源释放                                               | 身份隔离测试             |
| AU4  | 刷新、新标签、关闭后返回                    | 不伪造私有稿恢复；可定位公开作品，需用户重做选择                         | 浏览器旅程               |
| EX1  | 双击／Enter竞态、断线和202观察              | 一个新意图；快照不受下一稿影响；禁止自动收费重发                         | 既有执行回归             |
| EX2  | 停止观察后凭证超过一小时再恢复              | 查询原intent取得新proof，读取原任务，无新POST                            | 模拟时钟＋BFF            |
| EX3  | 结果未知、失败、402、退款证据未知           | 清楚区分；保留稿与原请求，不承诺免费或自动退款                           | 错误回归                 |
| MG1  | 多语言＋历史发布与未发布草稿迁移两次        | 无丢内容、改ID、误发布、引用漂移或数据提权                               | CMS真实数据库            |
| MG2  | 新版本配套切换和旧客户端请求                | 结构严格校验且兼容上游版本标签变化，无旧新字段双读；旧进程撤出后页面恢复 | 发布演练                 |
| MG3  | 详情、文档、目录、首页选材与私有历史        | 所有消费方正确；首页视觉不改变，私有历史仍隔离                           | 原有定向回归             |
| AN1  | 源作品编辑／撤销／新生成／原请求恢复        | 归因随快照变化；同intent只计一次，不改nativeBody                         | Core／BFF合同            |
| AN2  | 计费证据null、无上游成本或埋点接收缺失      | 明确未观测，不输出0消费、利润或完整漏斗结论                              | 报表核对                 |

Client 代码里程碑必须完成仓库规定 lint、typecheck、build、test，并通过受影响 creation、playground、auth、billing 和公共媒体的定向 E2E。CMS 和 Core 分别执行各自仓库真实门禁；CMS 迁移／唯一性／发布指针必须使用真实数据库，不能仅依靠内存 mock。报告实际用例数、适用覆盖率与外部联调边界。

## 9. 设计完成与上线条件

本设计已确定结构、类型转换、接口、草稿边界和迁移原则，没有待用户选择的功能分歧。仍有可核验但本次未获证据的外部就绪条件：首批真实配方及试跑、逐素材复用依据、实际内容维护人、事件接收和财务归因平台、部署版本与迁移演练。

这些条件的责任与验收均已列出；缺证据不能以本地 fixture 补造。仅做前端瀑布流可以交付浏览改进，但在真实配方供给和四模式执行验收完成前，不能宣称“做同款已上线可用”；商业数据链未接通前不能宣称转化提升。
