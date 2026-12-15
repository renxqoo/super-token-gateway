# OneAster 前端架构历史设计

状态：历史前端迁移阶段设计，已核销；保留当时的用户裁决和演示范围。当前运行时边界见 [长期架构](./long-term/DESIGN.md)、[公开内容设计](../features/payload-content/DESIGN.md) 与 [退役设计](./legacy-demo-retirement/DESIGN.md)。下文不描述当前产品数据源。

## 1. 用户裁决与边界

- 用户要求：在新分支重构现有网站，组件化、模块化，保留首页视觉；统一 OneAster 品牌；不实现后端。
- 用户裁决：提交并推送当前分支全部代码，包括原暂存规则与工具配置、首页命令栏样式和Base UI组件改动；交付到origin同名功能分支。
- 用户裁决：Next.js 负责应用，必须使用 Vitest，不单独配置 Vite。
- 用户裁决：仅保留网站交付，删除独立 HTML 离线产物。
- 用户裁决：shadcn 交互原语统一使用 Base UI，禁止 Radix UI；shadcn配置使用base-nova。导航使用Next Link，视觉变体与Base UI操作按钮共享，不把链接改成button角色。
- 本次覆盖现有首页、模型广场、文档和控制台/在线调用/模型详情/状态演示。登录、注册、真实支付、真实账户服务没有旧实现，属于后续产品开发，不在本次架构迁移中伪造。

## 2. 外部契约

- 页面使用 Next App Router：`/`、`/models`、`/docs`。页面间统一使用这些规范路由，不保留旧 HTML 路径别名。
- 模型广场保留 `q`、`capability`、`provider`、`sort`、`saved` 查询参数；`/docs?model=…` 保留所选模型，未知模型值作为转义文本展示。
- 模型数据保持六个既有 ID、示例价格和能力；示例接口固定为 `https://api.example.com/v1`，凭据固定为环境变量占位符。
- 收藏仅在浏览器存储，使用 `oneaster.saved-models` 单一键；不迁移旧品牌存储键，符合零兼容要求。保存失败时当前页面仍可使用。
- 弹窗通过显式 React 状态与回调打开；不使用 document 自定义事件总线。关闭、Escape、遮罩、焦点约束和恢复由 Base UI Dialog 处理。
- 用户裁决：多语言采用成熟第三方next-intl。通过NextIntlClientProvider/useTranslations与ICU消息管理，禁止按中英文if/else或ternary分支。语言注册表与feature消息目录可增加任意语言，默认英文；locale cookie为SSR偏好唯一来源，持久化失败不阻断当前Zustand状态。
- 任意模型名、密钥名、查询参数均由 React 文本节点编码；禁止把这些输入送入 innerHTML。
- 所有调用、账户、密钥、价格和状态保持本地演示语义；无外部模型网络请求。

## 3. 内部职责与依赖方向

`app → modules → components/ui + lib`。功能之间通过各自公开入口交互，数据定义统一到 catalog domain；基础组件不引用业务模块。

- `src/app`：页面装配、metadata、全局样式入口；不放数据筛选、弹窗业务或动画机制。
- `src/components/ui`：shadcn Base UI 基础件，使用 @base-ui/react 与 cva；每文件一个组件。
- `src/components/layout`：共享头部、导航、页脚及网站装配。
- `src/modules/home`：首页各区块、轮播与动画生命周期。
- `src/modules/catalog`：模型数据、筛选/URL/收藏、列表与详情展示契约。
- `src/modules/examples`：唯一示例生成器与请求配置。
- `src/modules/docs`：文档分节、键盘标签与滚动定位。
- `src/modules/demo`：控制台、演示密钥、模拟模型响应、状态预览。
- `src/i18n`：next-intl配置装配、语言注册表与消息聚合，处于功能之上；`src/lib/i18n`仅共享第三方hook与切换context，不反向引用feature。
- `src/lib`：剪贴板、共享示例项目事实和通用样式工具。`validation.ts` 集中无状态校验函数，供客户端和服务端共用；包含对象及自有键、字符串长度、控制字符、邮箱、数字串、金额分组、UUID 和安全整数范围校验，不依赖业务模块、React、Next.js 或服务端运行时。`isObject` 接受非 null 对象（含数组），`isRecord` 排除数组；`isOwnKey` 只接受字符串自有键。长度校验默认按 Unicode 码点计数，调用方可明确选择 UTF-16 码元；业务上下限、字段组合、规范化、DTO 映射与错误反馈由所属模块负责。
- 不处理真实认证、计费、存储、代理或监控；这些归属于未来独立后端服务，前端不得暗示已连接。

## 4. 工具与性能约束

- Bun 固定 1.4.3；依赖采用迁移时 npm registry 的最新稳定版本并精确锁定。
- 用户裁决：Next.js服务端渲染，生产使用next start，禁止纯静态导出。页面在服务端读取searchParams；SSR语言从请求cookie获取并注入next-intl。未来BFF属于Next服务端模块，本次不添加未授权的真实上游、认证、计费端点。
- 用户裁决：共享/业务状态统一使用Zustand；每个请求/页面通过工厂创建store并由provider持有，禁止跨请求共享用户状态。移除手工listeners/自制useSyncExternalStore订阅器。表单原子输入与浏览器动画资源保留局部生命周期。
- 用户裁决：布局、排版、颜色、边框、响应式与交互状态使用所属组件内的Tailwind工具类；精确几何允许arbitrary values。基础组件以shadcn/cva统一变体，不把旧选择器包进@apply或重新分割全局CSS。仅主题变量、字体与基础reset置于app全局入口；必要keyframes/SVG动画样式与所属功能就近放置。删除src/styles及geometry/surfaces/typography等编号文件。首页视觉仍是基线，通过桌面/移动截图及几何比对验证。
- 生产/测试统一 TypeScript；Vitest 通过 Bun 执行，oxlint 类型感知零告警，oxfmt 检查格式。
- 每个源文件不超过 400 行；每个组件文件一个组件；禁止代码注释。
- 用户裁决：不滥用useCallback/useEffect；派生值直接计算，交互直接事件处理。Effect仅用于外部订阅、动画和持久化初始化等必要同步，配套cleanup；无真实引用稳定性需求不加useCallback。
- 滚动/指针事件最多各组件一个待执行 animation frame；不得阻止原生页面 wheel/keyboard 滚动。
- 定时器、observer、媒体查询和窗口监听均绑定组件生命周期，卸载时全部清除。后台页和 reduced-motion 下停止持续动画。
- 不增加第三方字体网络依赖；保留现有本地 Inter 和品牌授权文件。

最终验收：[验证记录](VALIDATION.md)，包含四门、覆盖率、真实浏览器、双形态进程与假绿抽查结果。
