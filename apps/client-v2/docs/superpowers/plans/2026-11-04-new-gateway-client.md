# 新网关客户端对接实施计划

> 执行方式：superpowers:subagent-driven-development，隔离工作区实现，逐项复核后在客户端分支集成。

**Goal:** 保持现有 UI，对接新网关身份、钱包、Key、用量、充值、报价与在线文字／媒体试用。

**Architecture:** CMS 产品内容保持原数据源；原 Core 账号与执行 API 改用 native /api、TS /oneaster/v1 与登录钱包 /pg。保留现有模块公开入口，精确投影接口数据，不造旧资金与历史字段。

**Tech Stack:** 仓库锁定 Bun 1.4.4、Next 16.4.2、React、TypeScript、Vitest、Playwright。

**Spec:** 用户明确要求“拉一个分支完成新网关对接改造，不改 UI 只改变化接口”；网关 SHA 91827f078b7af42a54098abdcf0f65c4ba14a7e7 的源码和 OpenAPI 为接口基线。

## Global Constraints

- 不修改视觉、CMS 内容源、网关代码、线上业务数据；不做旧数据迁移。
- 无明确 push 指令，本任务先完成本地分支，不 push、合并或部署。
- 1 USD = 100 积分 = 1000000 quota；内部四位、展示两位，金额不经浮点舍入。
- 测试地址保留 /gateway-test 部署前缀；凭据不暴露，不共享 Root；运行时不得自动回落旧 Core。
- native success:false 即使 HTTP200 也失败；facade 与二进制单独解析；无等价能力使用现有不可用状态，不伪造账本、产物或成功。
- shared helper: src/lib/gateway-url.ts 的 readGatewayBaseURL(value):string|null、gatewayURL(base,path):URL；各模块继续使用原 AuthenticatedAccess 的 accessToken/user/upstreamUrl/timeoutMs，新增可选 origin。

## Tasks

### Task 1: 目标 URL 与契约基线

- [x] 新建 codex/new-gateway-client-integration 分支；读取 AGENTS 与真实脚本。
- [x] 写 URL 回归：保留前缀、无前缀、拒绝 credentials/query/traversal；观察缺实现时失败。
- [x] 实现 shared helper，通过对应 Vitest；保留 CMS 路径不变。

### Task 2: 原生认证

Files: src/modules/auth/service/* 及相关测试；共享 authenticated access 形状保持稳定。

- [x] 针对 native 登录结果、HttpOnly refresh、轮换、撤销、待 MFA 与加密能力写失败测试。
- [x] 修改 native status/login/register/self/refresh/logout 和 BFF Cookie 适配；不复用旧 oas 语义。
- [x] 运行 auth 套件与类型检查，报告缺口和独立提交，主集成复核。

### Task 3: 控制台钱包、Key、用量与充值

Files: src/modules/console 的 service、keys、analytics、billing 与 src/app/_actions 相应边界。

- [x] 针对 facade 数据、null/无限 Key、四位金额、筛选、分页、CSV 与净到账订单写失败测试。
- [x] 精确映射新字段，禁止使用页面累计当全量统计或补造预留；无真实账本则沿现有不可用状态。
- [x] 修改实际请求并测试写后读取、重复提交、错误；不真实下单；独立提交并复核。

### Task 4: 文字在线试用

Files: src/modules/studio/service/* 与必要的 lifecycle DTO 数据边界。

- [x] 针对 /pg 标准文本 SSE、权限与取消写失败测试。
- [x] 移除旧 playground 与 /oa run 查询依赖；保留现有本地会话，标准接口没有旧按 intent 恢复语义时不自动重发。
- [x] 验证 output/text/reasoning/tool/error、旧 Key 记录不可恢复边界；独立提交与复核。

### Task 5: 图片、视频与音频试用

Files: src/modules/media-studio/service/* 和必要数据契约边界。

- [x] 测试 /pg 标准图片视频任务及查询内容、素材引用；/pg 不支持音频时验证现有不可用状态；不假设旧 Core task ID。
- [x] 按 new-api 标准请求映射现有输入，KIE 上传用明确 references 接口；无长期图片历史时不伪造。
- [x] 验证失败、unknown、取消与安全下载；不自动重复生成；独立提交与复核。

### Task 6: 目录与价格

Files: src/modules/models/service/core/* 与报价契约的必要数据适配。

- [x] 测试 model-catalog list/detail、slash 编码、display_name/model_name、ratio/fixed/expression 与缺失配置。
- [x] 保留 CMS 展示，实际模型可用性和价格来自新网关；不能补造 context/output limit 或版本数字。
- [x] 验证首页、广场、详情价格消费者，独立提交与复核。

### Task 7: 总集成与浏览器

Files: scripts/* 现有隔离上游装置、e2e/*、.env.example 与部署文档。

公开模型详情保持原有 `PlaygroundPlaceholder`；协议适配通过已有模块测试及登录浏览器向同源 BFF 请求验收，不挂载新试用面板。

- [x] 集成各提交，更新共享测试装置为独立真实新契约；新无等价接口明确记录。
- [x] 运行 lint、typecheck、build、test 与受影响浏览器旅程（开发／生产），不削弱覆盖率。
- [x] 独立全分支审阅与回归；交付本地分支、迁移矩阵、结果及线上未验证边界。
