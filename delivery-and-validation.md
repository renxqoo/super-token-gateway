# 测试与可重复交付

## 验证命令

完整门禁由 [verify 脚本](package.json) 和 [CI 工作流](.github/workflows/verify.yml) 定义。隔离的生产故障与告警演练使用同一份脚本清单。

集成夹具使用测试 PostgreSQL 连接创建随机名的独立数据库，按需使用隔离 Redis 实例或命名空间。准备环境后可运行 `bun run test:integration`，也可用 `bun --env-file=.env.local test tests/integration --test-name-pattern <名称>` 选择用例。[Gateway 夹具](tests/integration/gateway-fixture.ts) · [Ledger 夹具](tests/integration/ledger-fixture.ts)

## 高价值测试来源

- [STG 发布与恢复审查](docs/reviews/2026-12-15-pr15-deployment.md) 记录版本兼容、安装与回滚的性质测试、双库恢复边界和可重跑的 Z3 模型。
- [产物验证](scripts/verify-artifact.ts) 在隔离目录使用构建后的应用验证端到端流程与账本归档。
- [耐久验证](scripts/verify-durability.ts) 运行独立产物，强杀 Gateway 后观察预扣回收，验证已提交操作的幂等重放，以及 `pg_dump`、`psql` 的逻辑备份恢复。
- [生产演练](docs/decisions/0011-production-operations.md#复现与计时) 使用临时回环服务验证运行角色、PostgreSQL 主备、PITR 和 Redis Sentinel。验证结论以演练的拓扑和样本为限。

性能验证使用 [现行基准](README.md#验证与基准) 和 [容量及对标契约](docs/performance/capacity-contract.md)。记录构建版本、并发、尾延迟、PG 耐久参数、逐请求结算、余额守恒与投递进度。
