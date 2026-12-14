# CMS 模型预览传输

## 接口与信任边界

readModelPreviewResponse({slug, locale}, {origin, token}) 只读取 CMS 已确认的 GET /api/content/models/{slug}/preview?locale={locale}，返回 unknown 交由模型模块的装配方解析。origin 由服务端受信 CMS 控制面配置提供，不接受浏览器提交的任意目标；本层复用公开内容的 HTTPS 或精确 loopback HTTP 校验，禁止凭据、路径、查询与 fragment。slug 使用主模型规范，locale 为规范 BCP47，不使用固定语言列表。scoped token 的格式、权限与绑定由调用方验证，本层只将其放进发往该固定控制面目标的 Authorization: Bearer 头。

请求不携带 Cookie，不缓存、不跟随重定向，不把 token 拼进 URL、错误信息或公共内容请求。401/403 及其他 4xx 是 rejected，404 是 not-found，5xx、网络与 5 秒总期限是 unavailable；其他非 200 状态、错误媒体类型、编码或 JSON 是 invalid-response。框架渲染控制信号继续抛出。

## 响应边界与资源清理

公开传输现有 readBoundedJson 逐字提取为 read-bounded-content.server.ts，并由 lib/content/server 显式导出；2 MiB 广告长度与流式字节限制、严格 UTF-8、JSON 解析和 reader finally 行为保持。既有 parseContentOrigin 同样通过 server 入口复用，不新增另一套校验规则。

预览请求使用 AbortController 和五秒总期限竞态。原生 pipeThrough 的 signal 将取消传递给流，不复制 bounded JSON 读取逻辑；请求完成、失败、超时和迟到响应均清理 timer、abort 和响应 body。上游错误只转成现有 ContentReadError，不传播内部异常文本、响应正文或 token。

## 验证

保留公开内容全部传输回归；预览覆盖固定路径与最小请求头、token 无 query/Cookie 外泄、重定向与状态分流、安全配置、媒体类型、UTF-8 分片和损坏、JSON、2 MiB 边界、网络失败、五秒总期限、迟到响应、reader/body 清理与框架信号。模型 payload per-file 门禁仍为 lines/functions 90%、branches 85%，不修改门禁。模型解析、token scope 和预览页面绑定由整合负责人负责。

## 本轮结果

预览请求与响应 73 用例、原公开传输 32 用例，共 3 文件 105 用例通过。定向覆盖新 preview transport、提取 bounded reader 和原 public HTTP transport 的 statements 99.05%（105/106）、branches 98.70%（76/77）、functions 100%（13/13）、lines 98.86%（87/88）。新 preview transport 四项均为 100%（statements 39/39、branches 33/33、functions 6/6、lines 33/33）；提取 reader 四项同为 100%（27/27、11/11、2/2、24/24）。新 payload 文件原 lines/functions 90%、branches 85% 门禁通过；这是定向范围，不代表全仓覆盖率。

lint 全入口通过，零错误、零警告且格式通过。提取前后 readBoundedJson 函数体经逐字比较相同，差别仅为 export 声明及文件位置。typecheck 仍只有前轮父任务保留负责的模型 page.tsx 第25行旧 SEO origin 调用错误，本轮新文件没有类型错误；构建和完整浏览器留待父整合执行。日志 /tmp/oneaster-preview-transport-{lint,typecheck,coverage}.log。

Vitest 的 happy-dom 提供的 TransformStream 和 AbortSignal 与服务端流的品牌不同；测试夹具使用 node:stream/web 的实际 TransformStream 及 WritableStream 控制器的原生 AbortSignal，验证信号取消、迟到响应和 reader 解锁，不替换生产 bounded reader。预览正文原样返回 unknown，媒体地址与完整模型解析由上层按 CMS 发布协议处理。
