# PR #15 运维 CLI 与发布链路审查

2026 年 12 月 15 日。审查 [PR #15](https://github.com/renxqoo/super-token-gateway/pull/15) 从 `2a645d21` 到 `a746a2b0` 的 75 个文件及其调用方。两路独立只读审查分别关注业务行为、工程结构和交付流程，随后用测试与独立环境复核。原提交存在会导致错误回退、恢复中断和误操作其他服务的问题，建议合入修复后再发布。

## 操作边界

- [CLI、TUI 与 MCP](../../apps/ops-cli/src/runtime.ts) 共用工具定义。初始化预览与执行都经过 [配置构造器](../../apps/ops-cli/src/core/config/schema.ts)。控制节点可用 `--gateway-internal-url` 指定 Gateway 内部地址。前端随 Console API 一起部署。服务管理需要 systemd，启用代理还需要 Caddy。若主机已有自己的 Caddyfile，先自行备份并移走，或关闭 STG 代理管理。
- [配置编译](../../apps/ops-cli/src/core/config/compiler.ts) 生成服务环境、单元文件和 Caddy 配置。状态及账务读取优先生效配置。已安装时，先通过 `stg config diff` 和 `stg config apply` 处理待应用的配置，再执行升级、回滚或恢复。主机锁只协调使用同一状态目录的本机操作。多节点共享数据库时须在其他节点同步停写与登录配置。
- [安装和升级](../../apps/ops-cli/src/core/services/lifecycle.ts) 通过签名清单选择平台、风味和组件，SQLite 记录提交代次与每个组件实际使用的发布目录。首次安装用 `stg install`。升级先用 `stg update --check`，涉及迁移须显式确认 `stg update --allow-schema-migration --yes`。迁移前严格停服务并默认备份。服务健康与账本守恒检查通过后才提交代次。Worker 独立节点须等 Gateway 完成账本迁移。
- [数据库管理](../../apps/ops-cli/src/core/services/db.ts) 在普通部署时保留已有服务登录密码。多节点使用相同登录时，事先同步对应配置。明确执行 `stg db roles --yes` 会按本机密钥重设服务登录密码。已装有 PostgreSQL 客户端的本地主机需自行提供可用的管理员连接。评估模式的内置 Worker 通过 `WORKER_DATABASE_URL` 和 `WORKER_DB_MAX` 独立连接同一账本，使用 Worker 角色，关闭时回收连接池。

## 已复现的问题与回归依据

| 风险与位置                                                                                                                           | 触发条件与原结果                                                                                                                    | 修复后可观察结果                                                                                                                          |
| ------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| 高 · [升级决策](../../apps/ops-cli/src/core/services/lifecycle.ts#L231)                                                              | 已安装时再次安装会绕过升级检查。首次 DDL 已把账本从 100 升到 110，健康或角色处理再次失败时，旧代码会退回只支持 100 的版本           | 重复安装在写入前被拒。完整升级读取两个库的实际版本，存在漂移时禁止单组件更新和自动回退，重试成功才解除维护                                |
| 高 · [备份校验和恢复](../../apps/ops-cli/src/core/services/db.ts#L587)                                                               | 空清单、漏库、换库仍可进入恢复。真实分区账本上 `pg_restore --clean` 无法删除继承约束 `ledger_entries_default_pkey`                  | 清单须覆盖生效库且逐文件核验长度与 SHA-256。单库事务中恢复并检查版本。连续两次恢复都读到原值，版本不符时保留写入后的值                    |
| 高 · [服务编排](../../apps/ops-cli/src/core/services/systemd.ts) 和 [卸载](../../apps/ops-cli/src/core/services/maintenance.ts#L231) | 缺失服务时仍可继续备份或迁移。维护期手工启动可插入。首次安装中途失败会残留服务。卸载误停 `stg-reports.service` 并删除无关 Caddyfile | 服务命令共用锁，停写失败时不执行 DDL。首次启动失败清理受管单元，重试可成功。只处理 STG 服务名及仍匹配受管内容的 Caddy 配置                |
| 高 · [角色管理](../../apps/ops-cli/src/core/services/db.ts#L81) 与 [内置 Worker](../../apps/gateway/src/app.ts#L649)                 | 第二台节点使用另一组配置初始化后，第一台连接报 PostgreSQL `28P01`。内置 Worker 原先沿用数据面连接                                   | [多节点回归](../../tests/integration/ops-cli-role.test.ts) 通过原登录建立新连接并检查角色。两种风味的编译配置均能运行一次真实 Worker 维护 |
| 高 · [失败补偿](../../apps/ops-cli/src/core/services/recovery.ts)                                                                    | 写文件或切换链接时磁盘写满，回滚仍报告恢复成功。恢复备份还会丢失上一版链接                                                          | 分别返回 `config_revert_failed` 或 `rollback_revert_failed` 并保留失败原因。数据恢复后 `current`、`previous` 与已提交代次一致             |
| 中 · [发布组装](../../scripts/build-release.ts#L422) 和 [安装脚本](../../scripts/install.sh)                                         | 契约实际为 12，清单写成 1。缺失、截断或等长改写的产物仍能生成校验表。macOS 自带 LibreSSL 无法完成签名校验                           | 读取共享契约常量，核验各风味实际文件并流式计算摘要。安装器选择支持 Ed25519 与 `pkeyutl -rawin` 的 OpenSSL。只改变版本元数据时保留组件链接 |
| 中 · [配置历史](../../apps/ops-cli/src/core/config/manager.ts#L397) 和 [控制台菜单](../../apps/ops-cli/src/tui/dashboard.ts#L52)     | `rev-9999` 之后第二次保存仍为 `rev-10000`。未初始化与未安装的菜单混淆。控制节点预览遗漏远端 Gateway 地址                            | 按数值排序并保留每次快照。按本机状态显示初始化、安装或升级。预览与落盘使用相同输入，待应用配置不改变运行中服务的查询目标                  |

## 恢复的限制和处置

只在 Gateway 和 Console 各自专用的 PostgreSQL 数据库上恢复。目标库应已有对应的迁移表。恢复会替换整个 `public`，会删除其中不在备份内的对象。其他用户 schema 或安装在 `public` 的扩展会使恢复被拒绝。手工在线备份分别读取两个库，不能据此推断跨库时间点完全一致。

[恢复流程](../../apps/ops-cli/src/core/services/maintenance.ts#L137) 在停服务前核对备份和当前组件的兼容性。进入维护后，在备份目录下的私有临时目录中将归档展开为明文 SQL，需要预留磁盘空间。正常退出和捕获到错误时均清理临时目录。每库用独立的 `psql --single-transaction` 锁定迁移表、重建 `public`、导入数据和校验迁移版本。

**两个数据库分别提交。** 在 PostgreSQL 17.11 临时集群中，备份时两库标记均为 1，随后改成 2。让第二库版本校验失败后，读到 `[1, 2]`。修正版本并重试同一备份，读到 `[1, 1]`。遇到此类失败需保持停写，核查原因后重试同一组备份，或按统一时间点恢复两库。确认服务健康、账本守恒和 Console 投影后再恢复流量。

## 性质和形式验证

[部署性质测试](../../apps/ops-cli/src/__test__/deployment-properties.test.ts) 通过签名离线包、临时状态库与可控主机执行，覆盖三组目标与 16 组在线版本的笛卡尔积。另有 [编译与应用启动契约](../../tests/unit/ops-cli-boot-contract.test.ts)、[部分组件升级](../../apps/ops-cli/src/__test__/lifecycle.test.ts)、[发布产物变异](../../scripts/__test__/build-release.test.ts) 和 [真实 PostgreSQL 恢复](../../tests/integration/ops-cli-restore.test.ts)。原脚本和状态用例使用真实 HTTP，移到 [安装集成测试](../../tests/integration/ops-cli-install-sh.test.ts) 和 [状态集成测试](../../tests/integration/ops-cli-status.test.ts)。服务替身的健康检查不再访问宿主端口。

对每个启用的数据库记已提交版本为 C、实测版本为 L、目标为 T。完整升级接受的必要条件为 L ≤ T。此时无需迁移等价于每库 L = T。再要求未漂移，即每库 C = L，就得到无需停写的充要条件 C = L = T。首次进入 DDL 前设置禁止自动回退的标记，重试时用数据库实测值重新判定。即使只有一库提交，只要 L ≠ C，重试也不能回到旧程序。

运行 `z3 docs/reviews/2026-12-15-pr15-deployment.smt2` 可复核 [10 个查询](2026-12-15-pr15-deployment.smt2)。第 1、7、9 项为 `sat`，分别给出旧版重试回退、空备份和跨库部分提交的见证。第 2 至 6、8、10 项为 `unsat`，覆盖停写条件、成功迁移的目标版本、失败恢复、单组件限制、备份文件与数据库对应关系，以及安全整数范围内的历史编号。

模型假设版本查询准确、迁移成功时达到目标、主机锁生效、维护期间没有外部写入。它不证明 TypeScript、PostgreSQL、远程主机或进程崩溃后的所有行为。按 `git log`，本 PR 首次引入 ops-cli、发布脚本与发布工作流。历史回归的范围为这条发布和运维链路。

## 本机验证记录

环境为 macOS arm64、Bun `1.5.0-canary.1+7a0dc3f4e`、PostgreSQL 17.11、Redis 7.4.12 和 Z3 5.5.0。测试库与日常开发库隔离。

- PR 原版定向测试 41 通过、2 失败。失败分别来自系统 LibreSSL 的签名算法支持和恢复用例访问宿主机端口超时。新增的版本规划、故障重试、清单变异、服务清理与配置历史用例也在对应缺陷存在时观察到了失败。
- `bun run verify` 完成类型检查、lint、格式、OpenAPI、单元测试、2,098 个集成测试和构建。后续的服务清理改动另跑了 `bun run check`、`bun run lint`、`bun run fmt:check`、`bun run test` 和涉及的真实 HTTP、PostgreSQL 用例。最终单元测试 3,642 个通过，运维相关定向测试 103 个通过，计数有重叠。
- 原版门禁停在 [产物验证](../../scripts/verify-artifact.ts#L68)。本机端口 19088 和 18092 已被占用，脚本将其他服务的就绪响应视为本次启动成功。已有 Console 对初始化请求返回 403，未创建管理员。仅在临时副本中把六个固定端口换为独立回环端口，保留全部断言，验证通过，包含 12 项 Console 部署检查和账本守恒。仓库原脚本未改，原命令在该环境下未整体通过。
- `bun run test:durability` 单独通过。强制退出后回收 16 笔预扣，释放与结算各 8 笔，提交后重放、备份恢复和守恒检查均通过。
- 两个前端工作区分别通过 `lint`、`typecheck` 和 `test`，管理端 467 个用例、客户端 99 个。使用临时签名密钥运行 `bun scripts/build-release.ts --version 0.15.0 --require-signature`，对 AOT、standard 的 CLI、离线安装预览、真实数据库迁移、状态和恢复做了本机验证。未执行 Linux systemd、Caddy、SSH 实机部署或 GitHub 发布，未采集覆盖率。
