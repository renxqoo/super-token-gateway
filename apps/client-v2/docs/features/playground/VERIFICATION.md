# Playground 最终验证记录

本次交付范围为 Client 与 CMS 的源码、契约、迁移和测试。Go/Gateway 未修改，未部署、未迁移业务数据库、未发布生产文案、未进行真实付费生成。媒体历史索引及尾帧映射由用户安排后端联调。

## Client

验证基准为 `94a5a519` 加本次 Playground 增量。四项实际命令 `bun run lint`、`bun run typecheck`、`bun run build`、`bun run test` 均退出 0；lint 零错误、零警告。

- Vitest：370 文件，4,409 用例通过。
- 全部采集文件覆盖率：statements 87.02%、branches 82.46%、functions 86.81%、lines 89.68%。`vitest.config.ts` 内配置的文件组门禁全部通过；这不表示存在或通过了全仓 90% 门槛。
- 完整 test 的浏览器冒烟：开发 14 项、生产 14 项通过。
- Playground 附加回归：开发 30 项、生产 30 项通过。
- Next MCP：对应最终候选项目，configErrors、sessionErrors 和 compilation issues 均为空。

附加回归入口为：

```sh
ONEASTER_E2E_MODE=development bun run test:e2e e2e/playground.spec.ts e2e/playground-media.spec.ts e2e/playground-text.spec.ts --workers=1 --max-failures=1
ONEASTER_E2E_MODE=production bun run test:e2e e2e/playground.spec.ts e2e/playground-media.spec.ts e2e/playground-text.spec.ts --workers=1 --max-failures=1
```

追加开发回归首次沿用累计缓存时出现登录前持续热刷新，页面停在认证恢复。保留日志后，仅停止本任务测试进程并备份隔离 `.next/e2e/dev`；未修改源码，冷缓存单用例及完整开发组重新通过。最终附加结果采用隔离冷缓存。未停止用户的 9090 开发服务。

验证覆盖真实 IndexedDB 20 完整轮与独立 pending、停止后继续与刷新、非正常终止恢复、原意图不新增 POST、账号/issuer/模型隔离、CAS、禁用存储；也覆盖真实 JPEG 转 PNG、选择/拖放/粘贴/排序/删除/交换、上传中编辑取消、整批产物、钱包语音、ASR/翻译 multipart、历史分页/资源/过期素材复用、图片显式转视频草稿和窄屏 RTL。

## 完整工作区合并验证

按用户明确授权，完整工作区合并包含其他任务的现有改动，并加入跨标签页账号历史清理修复。以下结果来自与最终工作区逐文件核对的完整快照，与上面的隔离 Playground 范围分别记录。

- `bun run lint`、`bun run typecheck`、`bun run build`、`bun run test` 均退出 0，lint 零错误、零警告。
- Vitest：372 文件，4,438 用例通过；配置采集范围的 statements 87.04%、branches 82.53%、functions 86.63%、lines 89.66%，配置内门禁通过。
- 完整 test 包含开发 14 项、生产 14 项冒烟通过。
- 组合生产定向回归先通过 52 项；恢复语义修复后，相关的 5 项回归再次通过。原有认证流程另通过 28 项生产回归。
- 干净开发缓存下，账号数据库与文本流程 13 项、Turnstile 4 项全部通过；临时装置沿用旧缓存时的 HMR restart 问题在停止并清理该隔离开发缓存后恢复，未修改业务代码或其他开发服务。
- 账号数据库使用持久化 epoch 与账号校验，同事务控制写入；初始化和清理同步申请跨标签页生命周期锁。独立审查确认排队或已启动的旧写入、待完成初始化均不能在退出后复活私有内容；5 项真实 IndexedDB 回归包含重新登录、同账号多标签页、账号切换及版本 1 升级保留数据。保存队列 3 项回归先失败后通过，历史模块最终 8 项通过。
- Turnstile 使用隔离 Cloudflare 边界验证按钮门禁、过期重试和服务端拒绝伪造 token；真实密钥尚未配置联调。密钥放在 `.env`，不进入版本控制。未部署、未进行真实付费生成。

## CMS

验证基准为 `c9f2a7f` 加 16 个 Playground 自有路径，运行时代码和测试与已审查候选逐字节一致，随后仅核对并修正文档交付状态。公告迁移 `0019` 保持不变，当前提交为 schema5 / `software-messages.v9` 与 `0020_playground_messages`，保留旧 schema2/3/4。

- `bun run lint`、`bun run typecheck`、`bun run build`、`bun run test` 均退出 0。
- Vitest：605 文件，4,549 用例通过。
- API 跨进程：12 文件，39 用例通过。
- 浏览器 gate：102 项通过，production 88、development 14。
- 覆盖率 statements 93.07%、branches 87.16%、functions 95.79%、lines 95.64%；全局及各配置组门禁全部通过。
- 构建保留既有 `collection-og-render.ts` 动态文件路径追踪提示，未修改该文件。

数据库测试使用独立本机 PostgreSQL 17.9 进程上的专用测试数据库，未连接业务数据库。本轮首次完整测试因初始测试 PostgreSQL 的 `max_locks_per_transaction=64` 出现 `out of shared memory` 而中断；保持源码不变，改用另一个 `max_locks_per_transaction=1024` 的隔离 PostgreSQL 进程后，重新运行完整 `bun run test` 退出 0。专用测试数据库已清理，本轮自建 PostgreSQL 已停止，数据目录与私有配置已删除。

## 独立审查与外部边界

CMS 同版本独立审查未发现 P1/P2。Client 完整审查发现并经全新上下文修复 ASR 多余字段、上传旧素材提交及停止轮计数；后续复查补修恢复捕获标记覆盖语义终止的问题。最终独立窄复查确认该修复，其他源码摘要保持不变，未留下已确认 P1/P2。

隔离 HTTP fixture 证明消费者协议、交互和取消行为，不证明生产后端归档、owner/source 过滤、跨设备历史或真实供应商尾帧映射。上线前需部署 CMS 迁移并发布启用语言的 Playground 文案，再对齐 [API-CONTRACT.md](./API-CONTRACT.md) 中的历史及能力接口。

隔离 Playground 验证与完整工作区合并验证分别标明范围；完整合并包含用户授权的其他任务改动。
