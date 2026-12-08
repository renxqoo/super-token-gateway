# 平台管理前端

Token Gateway 的平台管理后台，供平台管理员使用。它调用 Console API 的全部 `/admin/v1` 接口，不直接访问 Gateway。

界面基于 [shadcn-admin](https://github.com/satnaing/shadcn-admin)（MIT，见 `LICENSE`）。

## 本地开发

在仓库根目录安装依赖，并启动 Console API。管理端口默认为 `8093`。

```bash
bun install
bun run --filter @gateway/front-admin dev
```

开发服务器把 `/admin` 请求转发到 `http://127.0.0.1:8093`，所以前端页面的路由不能以 `/admin` 开头。

首次部署时，在登录页点击“创建首个管理员”，填写 Console 配置的初始管理员邮箱和初始化令牌。

## 部署

```bash
bun run --filter @gateway/front-admin build
```

构建产物在 `dist/`。静态服务器要把未匹配到文件的页面路径返回 `index.html`，API 可以按以下任一方式访问：

- **同源（推荐）**：把 `/admin/v1` 反向代理到 Console 管理端口，不需要设置环境变量。
- **跨域**：构建时设置 `VITE_ADMIN_API_ORIGIN`，值为 Console 管理 API 的来源，不含路径和末尾的 `/`。同时把前端来源加入 Console 的 `CONSOLE_ADMIN_CORS_ORIGINS`。

**Gateway 进程必须使用 UTC 时区（`TZ=UTC`）。** 在其他时区下，Gateway 会把部分时间错误地标成本地时区，费用、账本、预扣、额度批次和插件等页面显示的时间也会出错。前端无法分辨这些错误时间，因此没有做修正。

## 积分运营

财务菜单中的「积分订单」用于筛选待办、核对付款和办理退款。订单详情支持复制地址，返回时保留列表筛选和页码。「商品与定价」分别展示积分商品和兑换锚定价。「销售与预收」按付款时间和币种汇总，点击金额可查看贡献该金额的订单。

## 登录会话

- 访问令牌和刷新令牌保存在当前标签页的 `sessionStorage` 中，关闭标签页后需要重新登录。页面脚本可以读取这些令牌，因此部署时应设置严格的内容安全策略（CSP），并且不要引入不受信任的脚本。
- 多个请求同时遇到会话过期时，只会刷新一次。刷新被拒绝才会退出登录，网络错误或服务端错误不会退出。
- 写操作不会自动重试。唯一的例外是请求因令牌过期被拒绝，此时会在刷新后重发一次。结果未知时，页面会提示保留内容并重试；支持幂等的操作会沿用原来的请求 ID 或参考号。

## 价格选择

- **市场展示价**：编辑模型时，「保持不变」会显示已保存的费率、币种和价卡版本。能按版本匹配时也会显示关联模板。已有展示价会沿用保存时的版本，选择模板再保存才会采用该模板的最新费率。
- **路由和客户专属价**：选择价格模板时提交模板 ID，由后端先同步模板，再使用最新价格；无法同步时保存失败。手动填写的 ID 按价格版本提交，未修改的价格保持原版本。
- **模型接入和请求处理**：接口只接受价格版本。如果模板有尚未同步的更新，选项会标明这是旧价格。

## 目录结构

| 路径                | 内容                                                |
| ------------------- | --------------------------------------------------- |
| `src/api`           | 请求客户端、会话刷新，以及按业务划分的接口和类型    |
| `src/lib`           | 金额、计价、时间、校验和错误处理等独立函数          |
| `src/hooks`         | 通用 Hook，例如写操作和列表地址栏状态               |
| `src/components/ui` | shadcn/ui 基础组件                                  |
| `src/components`    | 布局、表单、表格、展示等通用组件，不包含业务规则    |
| `src/features`      | 按业务划分的页面、表单和规则                        |
| `src/routes`        | 路由和地址栏参数校验，`routeTree.gen.ts` 由工具生成 |
| `src/test-utils`    | 共享测试工具                                        |

下层代码不能引用上层代码，后端包只允许引用 `@gateway/kernel`。仓库根目录的 `tests/unit/architecture.test.ts` 会检查这些规则。

金额始终用最小单位的字符串或 `BigInt` 处理（精度 18 位），不转换成 `Number`，也不把不同币种相加。

## 新增或修改接口

1. 在 `src/api` 对应的业务文件中添加接口函数和类型。
2. 在 `src/features` 中使用。列表优先使用 `ResourceTable`，表单使用 `ApiForm` 或 `FormDialog`，需要确认的操作使用 `ConfirmAction`。
3. 在仓库根目录运行 `bun test tests/unit/admin-api-coverage.test.ts`。它会比较 Console 的实际路由和前端发出的请求，漏接或多出接口都会失败。

## 后端暂不支持的查询

以下数据没有查询接口，页面会说明这一点，不显示推测的数据：

- 组织列表和当前状态
- 已保存的对账预算和对账策略
- 插件发布记录

## 检查

在 `apps/front-admin` 目录运行：

```bash
bun run typecheck
bun run lint
bun run format:check
bun run knip
bun run test
bun run build
```

测试在 Chromium 中运行。首次运行前执行 `bun run test:browser:install`，该命令不会清理其他项目使用的 Playwright 浏览器。

`@types/node` 的版本必须与后端一致（见根目录 `bun.lock`）。如果版本不同，根目录的 `bun run check` 会同时加载两套 Node 类型，后端会出现类型错误。
